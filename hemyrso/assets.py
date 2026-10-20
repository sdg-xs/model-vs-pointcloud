"""Development-only uploaded workspace storage; artifact paths never cross the API."""
import copy
from contextlib import contextmanager
import hashlib
import json
import os
import shutil
from uuid import UUID, uuid4

import numpy as np

from .projects import ProjectStore, ProjectError, alignment, identity


class AssetStore(ProjectStore):
    model_limit = 256 * 1024 * 1024
    scan_limit = 1024 * 1024 * 1024

    @property
    def workspaces(self):
        return self.root / '.hemyrso' / 'workspaces'

    def workspace_directory(self, project_id):
        try:
            if str(UUID(project_id)) != project_id:
                raise ValueError()
        except (ValueError, TypeError, AttributeError):
            raise ProjectError('Workspace not found', 404)
        return self.workspaces / project_id

    def create_workspace(self, name):
        with self.guard:
            self.idle()
            project_id = str(uuid4())
            self.acquire(self.workspace_directory(project_id))
            self.project = dict(schema_version=1, workspace=True, id=project_id, name=name,
                output_dir=str(self.directory), ifc_path='', e57_path='', sources={},
                status='awaiting-assets', model_summary=None, scan_summary=None,
                artifacts={}, asset_registry={}, model_assets=None, scan_asset=None,
                alignment=alignment(), runs=[], active_run=None, findings=[])
            self.model = self.scan = None
            self.job = dict(status='idle', stage='Upload model and scan', error=None)
            self.save()
            return dict(projectId=project_id, name=name, status='awaiting-assets')

    def list_workspaces(self):
        result = []
        for path in sorted(self.workspaces.glob('*/manifest.json')):
            item = json.loads(path.read_text(encoding='utf-8'))
            result.append(dict(projectId=item['id'], name=item['name'], status=item['status']))
        return result

    def state(self):
        if not self.project or not self.project.get('workspace'):
            return super().state()
        with self.guard:
            project = copy.deepcopy(self.project)
            for key in ('output_dir', 'ifc_path', 'e57_path', 'sources', 'artifacts', 'asset_registry', 'derived_artifacts'):
                project.pop(key, None)
            project['projectId'] = project['id']
            for run in project['runs']:
                run['sources'] = {k:{field:v[field] for field in ('sha256','size')} for k,v in run.get('sources',{}).items()}
                run.pop('artifact', None)
            return dict(project=project, job=copy.deepcopy(self.job),
                limits=dict(modelBytes=self.model_limit, scanBytes=self.scan_limit))

    def open_workspace(self, project_id):
        with self.guard:
            self.idle()
            directory = self.workspace_directory(project_id)
            path = directory / 'manifest.json'
            if not path.is_file():
                raise ProjectError('Workspace not found', 404)
            project = json.loads(path.read_text(encoding='utf-8'))
            self.acquire(directory)
            for staging in directory.glob('staging-*'):
                self.cleanup_staging(staging,directory)
            self.project, self.model, self.scan = project, None, None
            self.job = project.get('job', dict(status='idle', stage='Opened', error=None))
            if self.job['status'] == 'running':
                self.job = dict(status='interrupted', stage='Interrupted job', error='Retry required')
            # Hash every stored byte before restoring geometry.
            for descriptor in project['asset_registry'].values():
                self.validated_artifact(descriptor['artifactId'])
            if project['model_assets']:
                self.restore_model(project['model_assets'])
            if project['scan_summary']:
                self.scan = {**project['scan_summary'], **self.read_arrays(project['artifacts']['scan'])}
            for run in project['runs']:
                self.read_arrays(run['artifact'])
            self.refresh_readiness()
            self.save()
            return self.state()

    def active_workspace(self, project_id):
        if not self.project or not self.project.get('workspace') or self.project['id'] != project_id:
            raise ProjectError('Upload belongs to a different active workspace', 409)

    def save_arrays(self, name, data, keys):
        reference = super().save_arrays(name, data, keys)
        if self.project.get('workspace'):
            actual = identity(self.artifact(reference))
            self.project.setdefault('derived_artifacts', {})[reference] = dict(
                sha256=actual['sha256'], byteLength=actual['size'],
                arrays={key:dict(shape=list(np.asarray(data[key]).shape), dtype=str(np.asarray(data[key]).dtype)) for key in keys})
        return reference

    def read_arrays(self, reference):
        if not self.project.get('workspace'):
            return super().read_arrays(reference)
        try:
            descriptor = self.project.get('derived_artifacts', {}).get(reference)
            actual = identity(self.artifact(reference))
            if not descriptor or actual['sha256'] != descriptor['sha256'] or actual['size'] != descriptor['byteLength']:
                raise ValueError('Digest or size mismatch')
            arrays = super().read_arrays(reference)
            if set(arrays) != set(descriptor['arrays']):
                raise ValueError('Array inventory mismatch')
            for key, array in arrays.items():
                metadata = descriptor['arrays'][key]
                if list(array.shape) != metadata['shape'] or str(array.dtype) != metadata['dtype'] or not np.isfinite(array).all():
                    raise ValueError('Array shape, dtype or values mismatch')
            if reference == self.project['artifacts'].get('scan'):
                self.validate_scan({**self.project['scan_summary'], **arrays})
            else:
                run = next((r for r in self.project['runs'] if r['artifact'] == reference), None)
                if run:
                    count = run['sample_count']
                    if arrays['points'].shape != (count, 3) or any(arrays[k].shape != (count,) for k in ('distances_mm','element_indices','suspect')):
                        raise ValueError('Run array counts mismatch')
                    indices = arrays['element_indices']
                    if indices.dtype.kind not in 'iu' or (indices < 0).any() or (indices >= len(run['elements'])).any():
                        raise ValueError('Run element index mismatch')
            return arrays
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise ProjectError('Stored derived artifact integrity check failed', 409) from error

    def validate_scan(self, scan):
        points = np.asarray(scan['points'])
        count = scan['sample_count']
        if type(count) is not int or count <= 0 or points.shape != (count, 3) or points.dtype.kind != 'f' or not np.isfinite(points).all():
            raise ValueError('Decoded scan point shape/count or values are invalid')
        if not count <= scan['valid_count'] <= scan['declared_count'] or scan['excluded_count'] != scan['declared_count'] - scan['valid_count']:
            raise ValueError('Decoded scan counts are inconsistent')

    def refresh_readiness(self):
        self.project['status'] = 'ready' if self.model is not None and self.scan is not None else 'awaiting-assets'

    def validated_artifact(self, artifact_id):
        descriptor = (self.project or {}).get('asset_registry', {}).get(artifact_id)
        if not descriptor:
            raise ProjectError('Artifact not found in active workspace', 404)
        path = self.artifact('assets/' + artifact_id)
        actual = identity(path)
        if actual['sha256'] != descriptor['sha256'] or actual['size'] != descriptor['byteLength']:
            raise ProjectError('Stored artifact integrity check failed', 409)
        return path

    def check_expected(self, expected):
        if not self.project or not self.project.get('workspace'):
            return
        required = dict(projectId=self.project['id'],
            modelVersionId=(self.project.get('model_assets') or {}).get('manifest', {}).get('modelVersionId'),
            scanVersionId=(self.project.get('scan_asset') or {}).get('scanVersionId'),
            alignmentRevision=self.project['alignment']['revision'])
        if expected is not None and not isinstance(expected,dict):
            raise ProjectError('Expected version contract must be an object')
        if expected is None or any(expected.get(k) != v for k, v in required.items()):
            raise ProjectError('Stale project, model, scan or alignment revision; refresh state', 409)

    def cleanup_staging(self, staging, directory):
        target=staging.resolve()
        parent=directory.resolve()
        if target.parent != parent or not target.name.startswith('staging-'):
            raise ProjectError('Staging cleanup target is outside the workspace')
        shutil.rmtree(target,ignore_errors=True)

    async def stage_upload(self, upload, directory, limit):
        target = directory / str(uuid4())
        digest, size = hashlib.sha256(), 0
        with target.open('wb') as output:
            while chunk := await upload.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise ProjectError('Upload exceeds configured size limit', 413)
                digest.update(chunk)
                output.write(chunk)
        if not size:
            raise ProjectError('Upload is empty')
        return target, dict(artifactId=target.name, sha256=digest.hexdigest(), byteLength=size)

    @contextmanager
    def publication(self):
        """Roll back in-memory state and new immutable files if manifest publication fails."""
        before=copy.deepcopy(self.project)
        model,scan,job=self.model,self.scan,copy.deepcopy(self.job)
        try:
            yield
        except BaseException:
            new_ids=set(self.project['asset_registry'])-set(before['asset_registry'])
            for artifact_id in new_ids:
                (self.directory/'assets'/artifact_id).unlink(missing_ok=True)
            self.project.clear()
            self.project.update(before)
            self.model,self.scan,self.job=model,scan,job
            raise

    def publish_files(self, staged):
        destination = self.directory / 'assets'
        destination.mkdir(exist_ok=True)
        for path, descriptor in staged:
            os.replace(path, destination / descriptor['artifactId'])
            self.project['asset_registry'][descriptor['artifactId']] = descriptor

    async def upload_scan(self, project_id, upload, expected):
        with self.guard:
            self.active_workspace(project_id)
            self.idle()
            self.check_expected(expected)
            project = self.project
            directory = self.directory
        staging = directory / ('staging-' + str(uuid4()))
        staging.mkdir()
        try:
            staged = await self.stage_upload(upload, staging, self.scan_limit)
            with self.guard:
                self.active_workspace(project_id)
                self.idle()
                self.check_expected(expected)
                with self.publication():
                    self.publish_files([staged])
                    descriptor = staged[1]
                    path = directory / 'assets' / descriptor['artifactId']
                    version = str(uuid4())
                    self.project['scan_asset'] = dict(scanVersionId=version, sourceSha256=descriptor['sha256'], artifact=descriptor)
                    self.project['sources']['e57'] = identity(path)
                    self.project['e57_path'] = str(path)
                    self.scan = None
                    self.project['scan_summary'] = None
                    self.project['active_run'] = None
                    self.project['alignment'] = alignment(self.project['alignment']['revision'] + 1)
                    self.refresh_readiness()
                    def work(token):
                        scan = self.import_e57(str(path), progress=self.stage)
                        self.validate_scan(scan)
                        with self.guard:
                            if self.project is not project or self.active_job is not token:
                                raise ProjectError('Workspace changed during scan decoding', 409)
                            if identity(path)['sha256'] != descriptor['sha256']:
                                raise ProjectError('Scan changed during decoding', 409)
                            self.project['scan_summary'] = {k:v for k,v in scan.items() if k != 'points'}
                            self.project['artifacts']['scan'] = self.save_arrays('scan-' + version, scan, ['points'])
                            self.project['scan_asset']['decodedGeometry'] = dict(
                                **copy.deepcopy(self.project['derived_artifacts'][self.project['artifacts']['scan']]),
                                converter=dict(name='hemyrso E57 decoder', implementation=self.import_e57.__module__+'.'+self.import_e57.__qualname__,
                                    voxel_m=scan.get('voxel_m'), max_points=scan.get('max_points')))
                            self.scan = scan
                            self.refresh_readiness()
                    result = self.submit('Decoding uploaded E57', work)
                    return dict(scanVersionId=version, sourceSha256=descriptor['sha256'], **result)
        finally:
            self.cleanup_staging(staging,directory)
            await upload.close()

    def validate_model(self, manifest, staged):
        try:
            json.dumps(manifest,allow_nan=False)
            if manifest['schemaVersion'] != 1 or not isinstance(manifest['modelVersionId'],str) or not manifest['modelVersionId']:
                raise ValueError('Unsupported model manifest')
            if manifest['projectId'] != self.project['id']:
                raise ValueError('Model belongs to another workspace')
            for key, (_, descriptor) in staged.items():
                if manifest['artifacts'][key] != {k:descriptor[k] for k in ('sha256','byteLength')}:
                    raise ValueError('Artifact hash or byte length mismatch')
            if manifest['sourceSha256'] != staged['ifc'][1]['sha256']:
                raise ValueError('IFC source hash mismatch')
            matrix=np.asarray(manifest['modelToProject'],dtype=float)
            if matrix.shape != (16,) or not np.isfinite(matrix).all():
                raise ValueError('Invalid modelToProject matrix')
            units=manifest['sourceUnits']['metresPerUnit']
            if not np.isfinite(units) or units <= 0:
                raise ValueError('Invalid source units')
            if not manifest['importer']['packages'] or not isinstance(manifest['importer']['settings'],dict):
                raise ValueError('Missing importer provenance')
            elements=manifest['elements']
            guids=[e['guid'] for e in elements]
            if not guids or any(not isinstance(g,str) or not g.strip() for g in guids) or len(set(guids)) != len(guids):
                raise ValueError('Missing or duplicate GUID identity')
            for e in elements:
                if not isinstance(e['type'],str) or not isinstance(e['name'],str):
                    raise ValueError('Invalid element table')
            mesh=manifest['mesh']
            if mesh['byteOrder']!='little-endian' or mesh['coordinateSystem']!='project-metres-z-up':
                raise ValueError('Unsupported mesh coordinate system')
            data=staged['mesh'][0].read_bytes()
            offset=0
            arrays={}
            # Counts describe typed-array scalars; XYZ vertex count is separate.
            for name,dtype,width in [('positions','<f8',8),('indices','<u4',4),('triangleElements','<u4',4)]:
                layout=mesh[name]
                count=layout['count']
                if type(count) is not int or count<=0 or layout['byteOffset']!=offset or layout['byteLength']!=count*width:
                    raise ValueError('Mesh buffer count/offset/length mismatch')
                if offset+count*width>len(data):
                    raise ValueError('Truncated mesh')
                arrays[name]=np.frombuffer(data,dtype=dtype,count=count,offset=offset).copy()
                offset+=count*width
            if offset!=len(data): raise ValueError('Unexpected mesh bytes')
            vertices=arrays['positions'].reshape(-1,3)
            indices=arrays['indices']
            triangles=arrays['triangleElements']
            if not np.isfinite(vertices).all(): raise ValueError('Mesh positions must be finite')
            if len(indices)%3 or indices.max()>=len(vertices): raise ValueError('Triangle index outside vertex buffer')
            if len(triangles)!=len(indices)//3 or triangles.max()>=len(elements): raise ValueError('Triangle element outside GUID table')
            counts=manifest['counts']
            if (counts['vertices'],counts['triangles'],counts['elements'])!=(len(vertices),len(triangles),len(elements)):
                raise ValueError('Manifest counts mismatch')
            bounds=np.array([manifest['bounds']['min'],manifest['bounds']['max']],dtype=float)
            actual=np.array([vertices.min(axis=0),vertices.max(axis=0)])
            if bounds.shape!=(2,3) or not np.isfinite(bounds).all() or not np.allclose(bounds,actual,rtol=1e-10,atol=1e-6):
                raise ValueError('Bounds mismatch')
            return dict(vertices=vertices,faces=indices.reshape(-1,3),triangle_elements=triangles,
                elements=elements,bounds=bounds.tolist(),warnings=manifest['warnings'])
        except (KeyError,TypeError,IndexError,OverflowError) as error:
            raise ProjectError('Malformed model manifest') from error

    def restore_model(self, assets):
        staged={k:(self.validated_artifact(v['artifactId']),v) for k,v in assets['artifacts'].items()}
        self.model=self.validate_model(assets['manifest'],staged)

    async def upload_model(self, project_id, manifest, uploads, expected):
        with self.guard:
            self.active_workspace(project_id)
            self.idle()
            self.check_expected(expected)
            project=self.project
            directory=self.directory
        staging=directory / ('staging-'+str(uuid4()))
        staging.mkdir()
        try:
            staged={}
            for key,upload in uploads.items():
                staged[key]=await self.stage_upload(upload,staging,self.model_limit)
            with self.guard:
                self.active_workspace(project_id)
                self.idle()
                self.check_expected(expected)
                model=self.validate_model(manifest,staged)
                if manifest['modelVersionId'] in project.get('model_versions', []) or any(run.get('modelVersionId')==manifest['modelVersionId'] for run in project['runs']):
                    raise ProjectError('Model version identity already used; import a new version',409)
                with self.publication():
                    self.publish_files(staged.values())
                    assets=dict(kind='stored',manifest=manifest,artifacts={k:v[1] for k,v in staged.items()})
                    self.project['model_assets']=assets
                    self.project.setdefault('model_versions',[]).append(manifest['modelVersionId'])
                    self.project['sources']['ifc']=identity(directory/'assets'/assets['artifacts']['ifc']['artifactId'])
                    self.project['ifc_path']=self.project['sources']['ifc']['path']
                    self.project['model_summary']={k:v for k,v in model.items() if k not in ('vertices','faces','triangle_elements')}
                    self.project['model_summary'].update(vertex_count=len(model['vertices']),triangle_count=len(model['faces']))
                    self.project['conversion']=dict(converter='That Open',importer=manifest['importer'],modelToProject=manifest['modelToProject'])
                    self.project['active_run']=None
                    self.project['alignment']=alignment(self.project['alignment']['revision']+1)
                    self.model=model
                    self.refresh_readiness()
                    self.save()
                    return assets
        finally:
            self.cleanup_staging(staging,directory)
            for upload in uploads.values(): await upload.close()

    def verify_artifacts(self):
        if self.project and self.project.get('workspace'):
            with self.guard:
                try:
                    references=list(self.project['model_assets']['artifacts'].values())
                    references.append(self.project['scan_asset']['artifact'])
                    for descriptor in references:
                        self.validated_artifact(descriptor['artifactId'])
                    self.read_arrays(self.project['artifacts']['scan'])
                except (ProjectError,OSError):
                    self.invalidate()

    def results(self, run_id=None):
        if not self.project or not self.project.get('workspace'):
            return super().results()
        with self.guard:
            if run_id is None:
                result=super().results()
            else:
                run=next((r for r in self.project['runs'] if r['id']==run_id),None)
                if not run: raise ProjectError('Run not found',404)
                result={**{k:v for k,v in run.items() if k!='artifact'},
                    **{k:v.tolist() for k,v in self.read_arrays(run['artifact']).items()}}
            result['sources']={k:{field:v[field] for field in ('sha256','size')} for k,v in result.get('sources',{}).items()}
            return result

    def finding(self, sample_index, state, notes, run_id=None):
        with self.guard:
            if self.project and self.project.get('workspace') and (not run_id or run_id != self.project['active_run']):
                raise ProjectError('Reviewed run is no longer active; refresh results', 409)
            result=super().finding(sample_index,state,notes)
            if self.project.get('workspace'):
                result.update(modelVersionId=self.project['model_assets']['manifest']['modelVersionId'],
                    scanVersionId=self.project['scan_asset']['scanVersionId'])
                self.save()
            return result

class UploadLimitMiddleware:
    """Bound multipart bytes while parsing, including chunked bodies without Content-Length."""
    def __init__(self, app, store):
        self.app, self.store = app, store

    async def __call__(self, scope, receive, send):
        from starlette.exceptions import HTTPException
        route=scope.get('path')
        if scope['type']!='http' or route not in ('/api/model-assets','/api/scan-assets'):
            return await self.app(scope,receive,send)
        limit=(3*self.store.model_limit if route=='/api/model-assets' else self.store.scan_limit)+1024*1024
        consumed=0
        async def bounded_receive():
            nonlocal consumed
            message=await receive()
            if message['type']=='http.request':
                consumed+=len(message.get('body',b''))
                if consumed>limit:
                    raise HTTPException(413,'Upload exceeds configured size limit')
            return message
        await self.app(scope,bounded_receive,send)
