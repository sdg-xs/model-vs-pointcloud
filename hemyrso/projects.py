"""Local project persistence and a single processing worker."""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from uuid import uuid4

import numpy as np

from . import geometry


def replace(source, target, attempts=10):
    """os.replace that tolerates the brief handles Windows antivirus/indexers hold on freshly written files."""
    for attempt in range(attempts):
        try:
            return os.replace(source, target)
        except PermissionError:
            if os.name != 'nt' or attempt == attempts - 1:
                raise
            time.sleep(0.02 * (attempt + 1))


def now():
    return datetime.now(timezone.utc).isoformat()


def identity(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    stat = Path(path).stat()
    return dict(path=str(path), size=stat.st_size, mtime_ns=stat.st_mtime_ns, sha256=digest.hexdigest())


def alignment(revision=0):
    return dict(matrix=np.eye(4).tolist(), confirmed=False, revision=revision, residuals_mm=[], rms_mm=None)


def offset_alignment(offset, revision):
    """Unconfirmed translation proposed by a PLY header offset; the user still checks and confirms it."""
    proposal = alignment(revision)
    for axis, value in enumerate(offset):
        proposal['matrix'][axis][3] = float(value)
    proposal.update(source='ply-header-offset', offset=[float(value) for value in offset])
    return proposal


class ProjectError(ValueError):
    def __init__(self, detail, code=400):
        super().__init__(detail)
        self.code = code


class ProjectStore:
    def __init__(self, root, import_ifc=geometry.load_ifc, import_scan=geometry.load_splat_ply):
        self.root = Path(root).resolve()
        self.import_ifc, self.import_scan = import_ifc, import_scan
        self.project = None
        self.job = dict(status='idle', stage='Select a project', error=None)
        self.model = self.scan = None
        self.guard = threading.RLock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='hemyrso')
        self.active_job = None
        self.lock = None
        self.directory = None

    def close(self):
        self.executor.shutdown(wait=True)
        self.release()

    def release(self):
        if self.lock:
            self.lock.close()
            self.lock = None

    def path(self, value):
        path = Path(value).expanduser()
        return (self.root / path).resolve() if not path.is_absolute() else path.resolve()

    def acquire(self, directory):
        if directory == self.directory and self.lock:
            return
        directory.mkdir(parents=True, exist_ok=True)
        handle = open(directory / '.hemyrso.lock', 'a+b')
        try:
            if os.name == 'nt':
                import msvcrt
                handle.seek(0)
                if not handle.read(1):
                    handle.write(b'0')
                    handle.flush()
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            raise ProjectError('Project is locked by another application instance', 409)
        self.release()
        self.lock, self.directory = handle, directory

    def artifact(self, reference):
        if not isinstance(reference, str) or Path(reference).is_absolute():
            raise ProjectError('Artifact reference must stay within the project output directory')
        path = (self.directory / reference).resolve()
        if not path.is_relative_to(self.directory) or path == self.directory:
            raise ProjectError('Artifact reference must stay within the project output directory')
        return path

    def save(self):
        self.project['job'] = copy.deepcopy(self.job)
        target = self.directory / 'manifest.json'
        temporary = target.with_suffix('.tmp')
        with temporary.open('w', encoding='utf-8') as output:
            json.dump(self.project, output, allow_nan=False, indent=2)
            output.flush()
            os.fsync(output.fileno())
        replace(temporary, target)

    def save_arrays(self, name, data, keys):
        reference = name + '.npz'
        target = self.artifact(reference)
        temporary = target.with_suffix('.tmp')
        with temporary.open('wb') as output:
            np.savez_compressed(output, **{key: np.asarray(data[key]) for key in keys})
            output.flush()
            os.fsync(output.fileno())
        replace(temporary, target)
        return reference

    def save_array_directory(self, name, data, keys):
        reference = name + '.arrays'
        target = self.artifact(reference)
        temporary = self.directory / (reference + '.' + str(uuid4()) + '.tmp')
        temporary.mkdir()
        try:
            inventory = {}
            for key in keys:
                filename = key + '.npy'
                with (temporary / filename).open('wb') as output:
                    np.save(output, np.asarray(data[key]), allow_pickle=False)
                    output.flush()
                    os.fsync(output.fileno())
                array = np.asarray(data[key])
                inventory[key] = dict(file=filename, shape=list(array.shape), dtype=str(array.dtype))
            index = temporary / 'index.json'
            with index.open('w', encoding='utf-8') as output:
                json.dump(dict(version=1, arrays=inventory), output, allow_nan=False, separators=(',', ':'))
                output.flush()
                os.fsync(output.fileno())
            replace(temporary, target)
        except Exception:
            shutil.rmtree(temporary, ignore_errors=True)
            raise
        return reference

    def read_arrays(self, reference):
        path = self.artifact(reference)
        if path.is_dir():
            index = json.loads((path / 'index.json').read_text(encoding='utf-8'))
            if index.get('version') != 1 or not isinstance(index.get('arrays'), dict):
                raise ValueError('Invalid array directory manifest')
            arrays = {}
            for key, metadata in index['arrays'].items():
                filename = metadata.get('file')
                if filename != key + '.npy':
                    raise ValueError('Invalid array directory filename')
                array_path = (path / filename).resolve()
                if not array_path.is_relative_to(path.resolve()):
                    raise ValueError('Array file escapes its artifact directory')
                arrays[key] = np.load(array_path, mmap_mode='r', allow_pickle=False)
            return arrays
        with np.load(path, allow_pickle=False) as archive:
            return {key: archive[key] for key in archive.files}

    def idle(self):
        if self.active_job is not None:
            raise ProjectError('A processing job is already running', 409)

    def ready(self):
        if not self.project or self.project['status'] != 'ready' or self.model is None or self.scan is None:
            raise ProjectError('Import ready, unchanged source geometry first', 409)
        try:
            for source in self.project['sources'].values():
                stat = Path(source['path']).stat()
                if stat.st_size != source['size'] or stat.st_mtime_ns != source['mtime_ns']:
                    raise OSError('Source identity changed')
        except OSError:
            self.invalidate()

    def invalidate(self):
        self.project['status'], self.project['active_run'] = 'invalid', None
        self.model = self.scan = None
        self.job = dict(status='running' if self.active_job is not None else 'failed', stage='Source identity check', error='Source files changed or unavailable; cached geometry and results are invalid. Import into a new output directory.')
        self.save()
        raise ProjectError(self.job['error'], 409)

    def state(self):
        from . import c2m
        with self.guard:
            project = copy.deepcopy(self.project)
            if project:
                project = {key: project[key] for key in ('id', 'name', 'status', 'output_dir', 'ifc_path', 'scan_path',
                           'model_summary', 'scan_summary', 'alignment', 'runs', 'active_run', 'findings')}
            return dict(project=project, job=copy.deepcopy(self.job),
                measurementEngine=dict(name='CCCoreLib C2M', **c2m.worker_status(), automaticSampling=True, fullScanC2M=True), defaults=dict(
                ifc_path=str(self.root / 'test_files/BS17-IFC.ifc'),
                scan_path=str(self.root / 'test_files/BS17-PLY-aligned.ply'),
                output_dir=str(self.root / '.hemyrso/bs17')))

    def stage(self, message):
        with self.guard:
            self.job['stage'] = message

    def submit(self, stage, work, kind=None):
        self.job = dict(status='running', stage=stage, error=None, **({'kind': kind} if kind else {}))
        self.save()
        token = object()
        self.active_job = token
        project = self.project
        def run():
            try:
                work(token)
                with self.guard:
                    if self.project is not project or self.active_job is not token:
                        raise ProjectError('Processing project changed; result discarded', 409)
                    self.job = dict(status='ready', stage='Ready', error=None)
                    self.save()
            except Exception as error:
                with self.guard:
                    if self.project is project and self.active_job is token:
                        if project['status'] == 'importing':
                            project['status'] = 'failed'
                        self.job = dict(status='failed', stage=self.job['stage'], error=str(error),
                                        **({'kind': kind} if kind else {}))
                        self.save()
            finally:
                with self.guard:
                    if self.active_job is token:
                        self.active_job = None
        try:
            self.executor.submit(run)
        except Exception:
            self.active_job = None
            raise
        return dict(job=copy.deepcopy(self.job))

    def create(self, ifc_path, scan_path, output_dir):
        with self.guard:
            self.idle()
            sources = [self.path(ifc_path), self.path(scan_path)]
            for path, suffix in zip(sources, ['.ifc', '.ply']):
                if path.suffix.lower() != suffix or not path.is_file():
                    raise ProjectError(f'Select a readable {suffix} source file: {path}')
                with path.open('rb'):
                    pass
            directory = self.path(output_dir)
            if (directory / 'manifest.json').exists():
                raise ProjectError('Project already exists; reopen it or choose a new output directory', 409)
            self.acquire(directory)
            self.model = self.scan = None
            self.project = dict(schema_version=1, id=str(uuid4()), name=sources[0].stem,
                output_dir=str(directory), ifc_path=str(sources[0]), scan_path=str(sources[1]),
                sources={}, status='importing', model_summary=None, scan_summary=None,
                artifacts={}, alignment=alignment(), runs=[], active_run=None, findings=[])
            project = self.project
            def work(token):
                self.stage('Hashing source files')
                identities = {key: identity(path) for key, path in zip(['ifc', 'scan'], sources)}
                try:
                    model = self.import_ifc(str(sources[0]), progress=self.stage)
                except Exception as error:
                    raise ValueError(f'IFC {sources[0]}: {error}') from error
                try:
                    scan = self.import_scan(str(sources[1]), progress=self.stage)
                except Exception as error:
                    raise ValueError(f'PLY {sources[1]}: {error}') from error
                if identities != {key: identity(path) for key, path in zip(['ifc', 'scan'], sources)}:
                    raise ValueError('Source files changed during import; choose a new project and retry')
                with self.guard:
                    if self.project is not project or self.active_job is not token:
                        raise ProjectError('Processing project changed; import discarded', 409)
                    self.project['sources'] = identities
                    self.project['model_summary'] = {k: v for k, v in model.items() if k not in ('vertices', 'faces', 'triangle_elements')}
                    self.project['model_summary'].update(vertex_count=len(model['vertices']), triangle_count=len(model['faces']))
                    self.project['scan_summary'] = {k: v for k, v in scan.items() if k != 'points'}
                    self.project['artifacts'] = dict(model=self.save_arrays('model', model, ['vertices', 'faces', 'triangle_elements']),
                        scan=self.save_arrays('scan', scan, ['points']))
                    self.project['conversion'] = dict(units='metres', converter='legacy-ifcopenshell', scan_voxel_m=scan['voxel_m'], scan_max_points=scan['max_points'])
                    if scan.get('header_offset'):
                        self.project['alignment'] = offset_alignment(scan['header_offset'], self.project['alignment']['revision'] + 1)
                    self.model, self.scan = model, scan
                    self.project['status'] = 'ready'
            return self.submit('Starting import', work)

    def open(self, output_dir):
        with self.guard:
            self.idle()
            directory = self.path(output_dir)
            if not (directory / 'manifest.json').is_file():
                raise ProjectError('No project manifest in this output directory')
            self.acquire(directory)
            self.project, self.model, self.scan = None, None, None
            self.job = dict(status='idle', stage='Opening project', error=None)
            project = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
            if project.get('schema_version') != 1:
                raise ProjectError('Unsupported project manifest version')
            for reference in project.get('artifacts', {}).values():
                self.artifact(reference)
            for run in project.get('runs', []):
                self.artifact(run['artifact'])
            self.project, self.model, self.scan = project, None, None
            project['output_dir'] = str(directory)
            self.job = project.get('job', dict(status='idle', stage='Opened', error=None))
            if self.job['status'] == 'running':
                self.job = dict(status='interrupted', stage=self.job['stage'],
                                error='Processing was interrupted because the application service restarted; run it again',
                                **({'kind': self.job['kind']} if self.job.get('kind') else {}))
                if project['status'] == 'importing':
                    project['status'] = 'interrupted'
                self.save()
            try:
                same = project['sources'] == {key: identity(self.path(project[key + '_path'])) for key in ['ifc', 'scan']}
            except OSError:
                same = False
            if project['status'] == 'ready' and not same:
                self.invalidate()
            if project['status'] == 'invalid':
                raise ProjectError('Source files changed; this project cache is invalid. Import into a new output directory.', 409)
            if project['status'] == 'ready':
                self.model = {**project['model_summary'], **self.read_arrays(project['artifacts']['model'])}
                self.scan = {**project['scan_summary'], **self.read_arrays(project['artifacts']['scan'])}
            return self.state()

    def set_alignment(self, source=None, target=None):
        with self.guard:
            self.idle()
            self.ready()
            revision = self.project['alignment']['revision'] + 1
            updated = alignment(revision)
            if source is not None:
                updated.update(geometry.solve_alignment(source, target), source_points=source, target_points=target)
            self.project['alignment'] = updated
            self.project['active_run'] = None
            self.save()
            return updated

    def confirm(self):
        with self.guard:
            self.idle()
            self.ready()
            self.project['alignment']['confirmed'] = True
            self.save()
            return self.project['alignment']

    def set_alignment_matrix(self, matrix):
        with self.guard:
            self.idle()
            self.ready()
            validated = geometry._matrix(matrix)
            updated = alignment(self.project['alignment']['revision'] + 1)
            updated.update(matrix=validated.tolist(), source='manual-transform')
            self.project['alignment'] = updated
            self.project['active_run'] = None
            self.save()
            return updated

    def verify_artifacts(self):
        """Uploaded adapters additionally verify their immutable derived artifacts."""

    def compare(self, settings):
        with self.guard:
            self.idle()
            self.ready()
            if not self.project['alignment']['confirmed']:
                raise ProjectError('Confirm alignment before comparison', 409)
            accepted = copy.deepcopy(self.project['alignment'])
            project, model, scan = self.project, self.model, self.scan
            sources = copy.deepcopy(project['sources'])
            settings = copy.deepcopy(settings)
            automatic = settings.pop('sampling_mode', None) == 'automatic'
            def verify_sources():
                try:
                    unchanged = sources == {key: identity(source['path']) for key, source in sources.items()}
                except OSError:
                    unchanged = False
                if not unchanged:
                    with self.guard:
                        self.invalidate()
                self.verify_artifacts()
            def work(token):
                self.stage('Verifying source hashes')
                verify_sources()
                automatic_settings = dict(source_path=sources['scan']['path'], result_directory=self.directory) if automatic else {}
                try:
                    result = geometry.compare_native(model['vertices'], model['faces'], model['triangle_elements'],
                        scan['points'], accepted['matrix'], progress=self.stage, **settings, **automatic_settings)
                except MemoryError as error:
                    raise RuntimeError('Insufficient memory for C2M comparison; use a smaller scan or free system resources') from error
                cleanup = result.pop('_cleanup', None)
                try:
                    self.stage('Verifying sources before publishing results')
                    verify_sources()
                    with self.guard:
                        if self.project is not project or self.active_job is not token:
                            raise ProjectError('Processing project changed; result discarded', 409)
                        self.ready()
                        run_id = str(uuid4())
                        array_keys = ['points', 'distances_mm', 'element_indices', 'suspect',
                                      'closest_points', 'triangle_indices', 'attribution_ambiguous']
                        summary = {key: value for key, value in result.items() if key not in array_keys}
                        summary.update(id=run_id, alignment_revision=accepted['revision'], alignment=accepted,
                            sources=sources, created_at=now(),
                            converter=copy.deepcopy(project.get('conversion', {'converter':'legacy-ifcopenshell'})),
                            modelVersionId=(project.get('model_assets') or {}).get('manifest', {}).get('modelVersionId'),
                            scanVersionId=(project.get('scan_asset') or {}).get('scanVersionId'),
                            artifactHashes={**{k:v['sha256'] for k,v in (project.get('model_assets') or {}).get('artifacts',{}).items()},
                                **({'scan':sources['scan']['sha256'], 'decodedScan':project['scan_asset']['decodedGeometry']['sha256']} if project.get('workspace') else {})},
                            scanGeometry=copy.deepcopy((project.get('scan_asset') or {}).get('decodedGeometry')),
                            elements=copy.deepcopy(model['elements']),
                            artifact=self.save_arrays('run-' + run_id, result, array_keys), status='ready')
                        self.project['runs'].append(summary)
                        self.project['active_run'] = run_id
                finally:
                    if cleanup:
                        cleanup()
            return self.submit('Starting comparison', work, kind='comparison')

    def results(self):
        with self.guard:
            self.ready()
            run = next((r for r in self.project['runs'] if r['id'] == self.project['active_run']), None)
            if not run or run['alignment_revision'] != self.project['alignment']['revision']:
                raise ProjectError('No active results for the current alignment', 409)
            return {**{k: v for k, v in run.items() if k != 'artifact'},
                    **{k: v.tolist() for k, v in self.read_arrays(run['artifact']).items()}}

    def finding(self, sample_index, state, notes):
        with self.guard:
            self.idle()
            result = self.results()
            if not 0 <= sample_index < result['sample_count']:
                raise ProjectError('Sample index is outside the active run')
            index = result['element_indices'][sample_index]
            element = self.model['elements'][index] if index >= 0 else None
            finding = dict(id=str(uuid4()), run_id=result['id'], sample_index=sample_index,
                guid=element['guid'] if element else None, element_type=element['type'] if element else None, location=result['points'][sample_index],
                distance_mm=result['distances_mm'][sample_index], tolerance_mm=result['tolerance_mm'],
                state=state, notes=notes, created_at=now())
            self.project['findings'].append(finding)
            self.save()
            return finding

    def review(self, finding_id, state, notes):
        with self.guard:
            self.idle()
            if not self.project:
                raise ProjectError('Open a project first', 409)
            finding = next((f for f in self.project['findings'] if f['id'] == finding_id), None)
            if not finding:
                raise ProjectError('Finding not found', 404)
            finding.update(state=state, notes=notes)
            self.save()
            return finding
