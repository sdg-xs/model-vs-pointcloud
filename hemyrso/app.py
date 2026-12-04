"""Same-origin, loopback-only HTTP interface for the local review application."""
from contextlib import asynccontextmanager
import csv
import hashlib
import io
import os
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Request, UploadFile, File, Form
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from . import geometry
from .projects import ProjectError
from .assets import AssetStore, UploadLimitMiddleware


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class Workspace(Input):
    name: str = Field(min_length=1, max_length=200)


class Versioned(Input):
    expected: dict | None = None


class UploadSelection(Versioned):
    ids: list[str] = Field(min_length=1)


class NewProject(Input):
    ifc_path: str = Field(min_length=1)
    scan_path: str = Field(min_length=1)
    output_dir: str = Field(min_length=1)


class OpenProject(Input):
    output_dir: str = Field(min_length=1)


class Alignment(Versioned):
    source_points: list[list[float]]
    target_points: list[list[float]]


class AlignmentTransform(Versioned):
    matrix: list[list[float]]


class Comparison(Versioned):
    bounds: list[list[float]] | None = None
    tolerance_mm: float = Field(default=20, gt=0)
    voxel_mm: float = Field(default=20, gt=0)
    max_points: int = Field(default=100000, ge=1, le=1000000, strict=True)
    sampling_mode: Literal['automatic'] | None = None


class Review(Versioned):
    state: Literal['unreviewed', 'confirmed', 'dismissed']
    notes: str = Field(default='', max_length=100000)


class Finding(Review):
    sample_index: int = Field(ge=0, strict=True)
    run_id: str | None = None


def create_app(root=None, import_ifc=geometry.load_ifc, import_scan=geometry.load_splat_ply, static_directory=None):
    root = Path(root or Path(__file__).resolve().parents[1]).resolve()
    frontend_directory = (root / (static_directory or os.environ.get('HEMYRSO_FRONTEND', 'frontend/dist'))).resolve()
    store = AssetStore(root, import_ifc, import_scan)
    @asynccontextmanager
    async def lifespan(app):
        yield
        store.close()
    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.store = store
    app.add_middleware(UploadLimitMiddleware,store=store)

    @app.middleware('http')
    async def local_only(request: Request, call_next):
        host = request.headers.get('host', '')
        valid = host in ('127.0.0.1:8765', 'localhost:8765', '[::1]:8765', '127.0.0.1', 'localhost', '[::1]')
        origin = request.headers.get('origin')
        if not valid or (origin is not None and origin != f'{request.url.scheme}://{host}'):
            return JSONResponse({'detail': 'Only this local application origin is allowed'}, status_code=403)
        if request.headers.get('sec-fetch-site') == 'cross-site':
            return JSONResponse({'detail': 'Cross-site requests are not allowed'}, status_code=403)
        if request.url.path in ('/api/model-assets', '/api/scan-assets'):
            limit = store.request_limit(request.url.path)
            try:
                declared = int(request.headers.get('content-length', '0'))
            except ValueError:
                return JSONResponse({'detail':'Invalid Content-Length'},status_code=400)
            if limit is not None and declared > limit:
                return JSONResponse({'detail':'Upload exceeds configured size limit'},status_code=413)
        response = await call_next(request)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'"
        return response

    @app.exception_handler(ProjectError)
    async def project_error(request, error):
        return JSONResponse({'detail': str(error)}, status_code=error.code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, error):
        return JSONResponse({'detail': '; '.join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in error.errors())}, status_code=400)

    @app.exception_handler(ValueError)
    @app.exception_handler(OSError)
    async def input_error(request, error):
        return JSONResponse({'detail': str(error)}, status_code=400)

    @app.post('/api/workspaces')
    def create_workspace(body: Workspace):
        return store.create_workspace(body.name)

    @app.get('/api/workspaces')
    def list_workspaces():
        return store.list_workspaces()

    @app.post('/api/workspaces/{project_id}/open')
    def open_workspace(project_id: str):
        return store.open_workspace(project_id)

    @app.delete('/api/workspaces/{project_id}')
    def delete_workspace(project_id: str):
        return store.delete_workspace(project_id)

    @app.post('/api/workspaces/{project_id}/uploads/{kind}/activate')
    def activate_upload(project_id: str, kind: Literal['model', 'scan'], body: UploadSelection):
        if len(body.ids) != 1:
            raise ProjectError('Select one upload to open')
        return store.activate_upload(project_id, kind, body.ids[0], body.expected)

    @app.delete('/api/workspaces/{project_id}/uploads/{kind}')
    def delete_uploads(project_id: str, kind: Literal['model', 'scan'], body: UploadSelection):
        return store.delete_uploads(project_id, kind, body.ids, body.expected)

    @app.get('/api/assets/{artifact_id}')
    def asset(artifact_id: str):
        with store.guard:
            return FileResponse(store.validated_artifact(artifact_id), media_type='application/octet-stream',
                headers={'Cache-Control':'no-store'})

    @app.post('/api/model-assets')
    async def upload_model(projectId: str = Form(...), manifest: str = Form(...), expected: str = Form(...),
                           fragments: UploadFile = File(...), mesh: UploadFile = File(...), ifc: UploadFile | None = File(None)):
        import json
        # A Fragments-source model has no IFC; validate_model requires the artifact set its source format needs.
        uploads = dict(fragments=fragments, mesh=mesh) if ifc is None else dict(ifc=ifc, fragments=fragments, mesh=mesh)
        return await store.upload_model(projectId, json.loads(manifest), uploads, json.loads(expected))

    @app.post('/api/scan-assets')
    async def upload_scan(projectId: str = Form(...), expected: str = Form(...), file: UploadFile = File(...)):
        import json
        if not (file.filename or '').lower().endswith('.ply'):
            await file.close()
            raise ProjectError('Site scan must be a Gaussian splat .ply file', 400)
        return await store.upload_scan(projectId, file, json.loads(expected))

    @app.get('/api/state')
    def state():
        return store.state()

    @app.post('/api/project')
    def create(body: NewProject):
        return store.create(**body.model_dump())

    @app.post('/api/project/open')
    def open_project(body: OpenProject):
        return store.open(body.output_dir)

    @app.get('/api/geometry')
    def get_geometry(include_model: bool = True):
        with store.guard:
            store.ready()
            scan = {key: store.scan[key] for key in ['bounds', 'sample_count', 'valid_count', 'declared_count', 'stations', 'voxel_m', 'max_points']}
            points = store.scan['points']
            if len(points) > 100000:
                points = points[np.linspace(0, len(points) - 1, 100000, dtype=np.int64)]
            scan.update(points=points.tolist(), preview_count=len(points), preview_sampled=len(points) < store.scan['valid_count'])
            result = dict(scan=scan, alignment=store.project['alignment'])
            if include_model:
                model = {key: store.model[key] for key in ['vertices', 'faces', 'triangle_elements', 'elements', 'bounds']}
                result['model'] = {k: v.tolist() if isinstance(v, np.ndarray) else v for k, v in model.items()}
            return result

    @app.get('/api/ifc')
    def get_ifc():
        with store.guard:
            store.ready()
            source = store.project['sources'].get('ifc')
            if source is None:
                raise ProjectError('The current model was uploaded as Fragments and has no IFC source', 404)
            content = Path(source['path']).read_bytes()
            if hashlib.sha256(content).hexdigest() != source['sha256']:
                store.invalidate()
            return Response(content, media_type='application/octet-stream', headers={
                'Cache-Control': 'no-store', 'X-Hemyrso-Project': store.project['id']})

    @app.post('/api/alignment')
    def set_alignment(body: Alignment):
        with store.guard:
            store.check_expected(body.expected)
            return store.set_alignment(body.source_points, body.target_points)

    @app.post('/api/alignment/transform')
    def set_alignment_transform(body: AlignmentTransform):
        with store.guard:
            store.check_expected(body.expected)
            return store.set_alignment_matrix(body.matrix)

    @app.delete('/api/alignment')
    def reset_alignment(body: Versioned = Versioned()):
        with store.guard:
            store.check_expected(body.expected)
            return store.set_alignment()

    @app.post('/api/alignment/confirm')
    def confirm_alignment(body: Versioned = Versioned()):
        with store.guard:
            store.check_expected(body.expected)
            return store.confirm()

    @app.post('/api/alignment/unlock')
    def unlock_alignment(body: Versioned = Versioned()):
        with store.guard:
            store.check_expected(body.expected)
            return store.unlock_alignment()

    @app.post('/api/compare')
    def compare(body: Comparison):
        if body.bounds is not None:
            bounds = np.asarray(body.bounds)
            if bounds.shape != (2, 3) or not np.isfinite(bounds).all() or (bounds[0] > bounds[1]).any():
                raise ProjectError('Bounds must be finite minimum and maximum metre coordinates')
        settings = body.model_dump(exclude={'expected'})
        if body.sampling_mode == 'automatic':
            if 'max_points' in body.model_fields_set:
                raise ProjectError('Automatic comparison cannot specify a point cap')
            settings.pop('max_points')
            if 'voxel_mm' not in body.model_fields_set:
                settings['voxel_mm'] = None
        else:
            settings.pop('sampling_mode')
        with store.guard:
            store.check_expected(body.expected)
            return store.compare(settings)

    @app.get('/api/results')
    def results(runId: str | None = None):
        return store.results(runId) if runId is not None else store.results()

    @app.get('/api/results/{run_id}/metadata')
    def result_metadata(run_id: str):
        return store.result_metadata(run_id)

    @app.get('/api/results/{run_id}/chunks')
    def result_chunk(run_id: str, offset: int = 0, limit: int = 100000):
        return store.result_chunk(run_id, offset, limit)

    @app.post('/api/findings')
    def finding(body: Finding):
        with store.guard:
            store.check_expected(body.expected)
            return store.finding(**body.model_dump(exclude={'expected'}))

    @app.patch('/api/findings/{finding_id}')
    def review(finding_id: str, body: Review):
        with store.guard:
            store.check_expected(body.expected)
            return store.review(finding_id, **body.model_dump(exclude={'expected'}))

    @app.get('/api/export.csv')
    def export(include_all: bool = False):
        with store.guard:
            if not store.project:
                raise ProjectError('Open a project first', 409)
            output = io.StringIO(newline='')
            fields = ['id', 'run_id', 'sample_index', 'guid', 'element_type', 'x_m', 'y_m', 'z_m', 'distance_mm', 'tolerance_mm', 'state', 'notes', 'created_at', 'modelVersionId', 'scanVersionId']
            writer = csv.DictWriter(output, fieldnames=fields)
            writer.writeheader()
            for finding in store.project['findings']:
                if not include_all and finding['state'] != 'confirmed':
                    continue
                row = {k: v for k, v in finding.items() if k != 'location'}
                row.update(zip(['x_m', 'y_m', 'z_m'], finding['location']))
                for key, value in row.items():
                    if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@', '\t', '\r', '\n')):
                        row[key] = "'" + value
                writer.writerow(row)
            return Response(output.getvalue(), media_type='text/csv; charset=utf-8', headers={'Content-Disposition': 'attachment; filename="bimvscloud-findings.csv"'})

    @app.get('/{path:path}')
    def static(path: str):
        if path.startswith('api/'):
            raise ProjectError('Endpoint not found', 404)
        directory = frontend_directory
        target = (directory / (path or 'index.html')).resolve()
        if not target.is_relative_to(directory) or not target.is_file():
            raise ProjectError('Frontend asset not found; build frontend first', 404)
        return FileResponse(target)

    return app


app = create_app()
