"""Development-only uploaded workspace storage; artifact paths never cross the API."""
import copy
from contextlib import contextmanager, nullcontext
import hashlib
import json
import logging
import os
import shutil
from pathlib import PureWindowsPath
from uuid import UUID, uuid4

import numpy as np

from .projects import ProjectStore, ProjectError, alignment, identity, offset_alignment, replace


def canonical_id(value):
    try:
        return str(UUID(value)) == value
    except (ValueError, TypeError, AttributeError):
        return False


def unlocked(directory):
    """True when no application instance holds the project's lock file."""
    path = directory / '.hemyrso.lock'
    if not path.exists():
        return True
    with open(path, 'r+b') as handle:
        try:
            if os.name == 'nt':
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(handle, fcntl.LOCK_UN)
        except OSError:
            return False
    return True


class AssetStore(ProjectStore):
    # Set byte counts to impose upload limits when required by a deployment.
    model_limit = None
    # Artifacts each model source format must upload; a .frag source is also the Fragments artifact.
    model_sources = {'ifc': frozenset({'ifc', 'fragments', 'mesh'}), 'fragments': frozenset({'fragments', 'mesh'})}
    scan_limit = None

    def request_limit(self, route):
        """Multipart body bound for an upload route, or None when the route is unlimited."""
        if route.endswith('model-assets'):
            return None if self.model_limit is None else 3 * self.model_limit + 1024 * 1024
        return None if self.scan_limit is None else self.scan_limit + 1024 * 1024

    @property
    def workspaces(self):
        return self.root / '.hemyrso' / 'workspaces'

    def workspace_directory(self, project_id):
        if not canonical_id(project_id):
            raise ProjectError('Workspace not found', 404)
        return self.workspaces / project_id

    def create_workspace(self, name):
        with self.guard:
            self.idle()
            project_id = str(uuid4())
            self.acquire(self.workspace_directory(project_id))
            self.project = dict(schema_version=1, workspace=True, id=project_id, name=name,
                output_dir=str(self.directory), ifc_path='', scan_path='', sources={},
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
            if not canonical_id(path.parent.name):
                continue
            item = json.loads(path.read_text(encoding='utf-8'))
            result.append(dict(projectId=item['id'], name=item['name'], status=item['status']))
        return result

    def delete_workspace(self, project_id):
        with self.guard:
            directory = self.workspace_directory(project_id)
            if not (directory / 'manifest.json').is_file():
                raise ProjectError('Workspace not found', 404)
            if self.project and self.project.get('id') == project_id:
                self.idle()
                if any(directory.glob('staging-*')):
                    raise ProjectError('An upload to this project is still in progress', 409)
                # Close the open project so its lock and files are released before removal.
                self.release()
                self.project = self.model = self.scan = None
                self.directory = None
                self.job = dict(status='idle', stage='Select a project', error=None)
            if not unlocked(directory):
                raise ProjectError('Project is open in another application instance', 409)
            # Renaming first makes the project disappear atomically; a failed cleanup leaves no listed remnant.
            trash = self.workspaces / ('deleting-' + str(uuid4()))
            try:
                replace(directory, trash)
            except OSError:
                raise ProjectError('Project files are in use; close them and retry', 409)
            shutil.rmtree(trash, ignore_errors=True)
            return dict(projectId=project_id, deleted=True)

    def state(self):
        if not self.project or not self.project.get('workspace'):
            return super().state()
        from . import c2m
        with self.guard:
            project = copy.deepcopy({k:v for k,v in self.project.items() if k not in ('inactive_uploads', 'pending_unlinks', 'pair_alignments')})
            project['uploads'] = {}
            model_id = (self.project.get('model_assets') or {}).get('manifest', {}).get('modelVersionId')
            for kind in ('model', 'scan'):
                current = self.current_upload(kind)
                entries = self.project.get('inactive_uploads', {}).get(kind, {})
                uploads = [(key, entry, False) for key, entry in reversed(entries.items())]
                if current:
                    uploads.insert(0, (*current, True))
                project['uploads'][kind] = []
                for key, entry, active in uploads:
                    item = dict(id=key, name=self.upload_name(kind, entry['asset']),
                        active=active, available=kind == 'model' or bool(entry.get('summary')))
                    if kind == 'scan':
                        saved = self.project.get('pair_alignments', {}).get(model_id, {}).get(key)
                        item['locked'] = (self.project['alignment']['confirmed'] if active else bool(saved and saved['confirmed'])) if model_id else None
                    project['uploads'][kind].append(item)
            for key in ('output_dir', 'ifc_path', 'scan_path', 'e57_path', 'sources', 'artifacts', 'asset_registry', 'derived_artifacts'):
                project.pop(key, None)
            project['projectId'] = project['id']
            for run in project['runs']:
                run['sources'] = {k:{field:v[field] for field in ('sha256','size')} for k,v in run.get('sources',{}).items()}
                run.pop('artifact', None)
            return dict(project=project, job=copy.deepcopy(self.job),
                measurementEngine=dict(name='CCCoreLib C2M', **c2m.worker_status(), automaticSampling=True, fullScanC2M=True),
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
                self.job = dict(status='interrupted', stage=self.job['stage'],
                                error='Processing was interrupted because the application service restarted; run it again',
                                **({'kind': self.job['kind']} if self.job.get('kind') else {}))
            # Hash every stored byte before restoring geometry.
            for descriptor in project['asset_registry'].values():
                self.validated_artifact(descriptor['artifactId'])
            if project['model_assets']:
                self.restore_model(project['model_assets'])
            if project['scan_summary']:
                self.scan = {**project['scan_summary'], **self.read_arrays(project['artifacts']['scan'])}
            for run in project['runs']:
                self.read_arrays(run['artifact'])
            self.recover_upload_names()
            self.cleanup_removed_uploads()
            self.refresh_readiness()
            self.save()
            return self.state()

    def active_workspace(self, project_id):
        if not self.project or not self.project.get('workspace') or self.project['id'] != project_id:
            raise ProjectError('Upload belongs to a different active workspace', 409)

    def save_arrays(self, name, data, keys):
        if self.project.get('workspace') and name.startswith('run-'):
            reference = super().save_array_directory(name, data, keys)
        else:
            reference = super().save_arrays(name, data, keys)
        if self.project.get('workspace'):
            if self.artifact(reference).is_dir():
                index = identity(self.artifact(reference) / 'index.json')
                arrays = {}
                byte_length = index['size']
                for key in keys:
                    actual = identity(self.artifact(reference) / (key + '.npy'))
                    byte_length += actual['size']
                    array = np.asarray(data[key])
                    arrays[key] = dict(shape=list(array.shape), dtype=str(array.dtype),
                                       sha256=actual['sha256'], byteLength=actual['size'])
                self.project.setdefault('derived_artifacts', {})[reference] = dict(
                    storage='npy-directory', indexSha256=index['sha256'],
                    indexByteLength=index['size'], byteLength=byte_length, arrays=arrays)
            else:
                actual = identity(self.artifact(reference))
                self.project.setdefault('derived_artifacts', {})[reference] = dict(
                    sha256=actual['sha256'], byteLength=actual['size'],
                    arrays={key:dict(shape=list(np.asarray(data[key]).shape), dtype=str(np.asarray(data[key]).dtype)) for key in keys})
        return reference

    def _verified_array_directories(self):
        if not hasattr(self, '_verified_arrays'):
            self._verified_arrays = {}
        return self._verified_arrays

    def _legacy_array_cache(self):
        if not hasattr(self, '_legacy_arrays'):
            self._legacy_arrays = {}
        return self._legacy_arrays

    def _array_directory_signature(self, reference):
        directory = self.artifact(reference)
        signature = []
        for path in sorted(directory.iterdir(), key=lambda item: item.name):
            stat = path.lstat()
            signature.append((path.name, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns,
                              stat.st_ino, stat.st_mode))
        return tuple(signature)

    def read_arrays(self, reference):
        if not self.project.get('workspace'):
            return super().read_arrays(reference)
        try:
            descriptor = self.project.get('derived_artifacts', {}).get(reference)
            path = self.artifact(reference)
            if not descriptor:
                raise ValueError('Missing artifact descriptor')
            if descriptor.get('storage') == 'npy-directory':
                signature = self._array_directory_signature(reference)
                verified = self._verified_array_directories().get(reference) == signature
                index = path / 'index.json'
                if not verified:
                    if index.is_symlink() or not index.is_file():
                        raise ValueError('Invalid array directory manifest file')
                    actual_index = identity(index)
                    if (actual_index['sha256'] != descriptor['indexSha256'] or
                            actual_index['size'] != descriptor['indexByteLength']):
                        raise ValueError('Manifest digest or size mismatch')
                    inventory = json.loads(index.read_text(encoding='utf-8'))
                    if (inventory.get('version') != 1 or not isinstance(inventory.get('arrays'), dict) or
                            set(inventory['arrays']) != set(descriptor['arrays'])):
                        raise ValueError('Array manifest inventory mismatch')
                    expected_files = {'index.json'}
                    for key, metadata in descriptor['arrays'].items():
                        if not isinstance(key, str) or not key.isidentifier():
                            raise ValueError('Invalid array name')
                        filename = key + '.npy'
                        expected_files.add(filename)
                        array_path = path / filename
                        if array_path.is_symlink() or not array_path.is_file():
                            raise ValueError('Invalid array file')
                        actual = identity(array_path)
                        if actual['sha256'] != metadata['sha256'] or actual['size'] != metadata['byteLength']:
                            raise ValueError('Array digest or size mismatch')
                        if inventory['arrays'][key] != dict(
                                file=filename, shape=metadata['shape'], dtype=metadata['dtype']):
                            raise ValueError('Array manifest metadata mismatch')
                    if {item[0] for item in signature} != expected_files:
                        raise ValueError('Unexpected files in array artifact directory')
            else:
                stat = path.stat()
                signature = (stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_ino)
                cached = self._legacy_array_cache().get(reference)
                if cached and cached[0] == signature:
                    return cached[1]
                actual = identity(path)
                if actual['sha256'] != descriptor['sha256'] or actual['size'] != descriptor['byteLength']:
                    raise ValueError('Digest or size mismatch')
                verified = False
            arrays = super().read_arrays(reference)
            if set(arrays) != set(descriptor['arrays']):
                raise ValueError('Array inventory mismatch')
            if not verified:
                for key, array in arrays.items():
                    metadata = descriptor['arrays'][key]
                    if list(array.shape) != metadata['shape'] or str(array.dtype) != metadata['dtype']:
                        raise ValueError('Array shape, dtype or values mismatch')
                    for start in range(0, len(array), 1_000_000):
                        if not np.isfinite(array[start:start + 1_000_000]).all():
                            raise ValueError('Array contains non-finite values')
                if reference == self.project['artifacts'].get('scan'):
                    self.validate_scan({**self.project['scan_summary'], **arrays})
                else:
                    run = next((r for r in self.project['runs'] if r['artifact'] == reference), None)
                    if run:
                        count = run['sample_count']
                        if arrays['points'].shape != (count, 3) or any(arrays[k].shape != (count,) for k in ('distances_mm','element_indices','suspect')):
                            raise ValueError('Run array counts mismatch')
                        indices = arrays['element_indices']
                        native = run.get('engine', {}).get('name') == 'CCCoreLib C2M'
                        if native and (arrays.get('closest_points', np.empty((0,))).shape != (count, 3) or
                                       arrays.get('triangle_indices', np.empty((0,))).shape != (count,) or
                                       arrays.get('attribution_ambiguous', np.empty((0,))).shape != (count,)):
                            raise ValueError('Native run array counts mismatch')
                        if indices.dtype.kind not in 'iu':
                            raise ValueError('Run element index mismatch')
                        for start in range(0, count, 1_000_000):
                            end = min(start + 1_000_000, count)
                            batch = indices[start:end]
                            if ((batch < (-1 if native else 0)).any() or (batch >= len(run['elements'])).any() or
                                    (native and not np.array_equal(batch == -1, arrays['attribution_ambiguous'][start:end]))):
                                raise ValueError('Run element index mismatch')
            if descriptor.get('storage') == 'npy-directory':
                self._verified_array_directories()[reference] = signature
            else:
                legacy_cache = self._legacy_array_cache()
                legacy_cache.clear()
                legacy_cache[reference] = (signature, arrays)
            return arrays
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise ProjectError('Stored derived artifact integrity check failed', 409) from error

    def validate_scan(self, scan):
        points = np.asarray(scan['points'])
        count = scan['sample_count']
        if type(count) is not int or count <= 0 or points.shape != (count, 3) or points.dtype.kind != 'f':
            raise ValueError('Decoded scan point shape/count or values are invalid')
        for start in range(0, count, 1_000_000):
            if not np.isfinite(points[start:start + 1_000_000]).all():
                raise ValueError('Decoded scan point shape/count or values are invalid')
        if not count <= scan['valid_count'] <= scan['declared_count'] or scan['excluded_count'] != scan['declared_count'] - scan['valid_count']:
            raise ValueError('Decoded scan counts are inconsistent')

    def refresh_readiness(self):
        self.project['status'] = 'ready' if self.model is not None and self.scan is not None else 'awaiting-assets'

    def recover_upload_names(self):
        # Older manifests kept the bytes and their digest, but not the name from the picker.
        missing = {}
        for kind, suffix in (('model', '.ifc'), ('scan', '.ply')):
            current = self.current_upload(kind)
            entries = list(self.project.get('inactive_uploads', {}).get(kind, {}).values())
            if current:
                entries.append(current[1])
            for entry in entries:
                asset = entry['asset']
                if not asset.get('filename'):
                    blob = asset['artifacts'].get('ifc') if kind == 'model' else asset['artifact']
                    if blob is None:
                        continue
                    missing.setdefault((suffix, blob['byteLength']), []).append((blob['sha256'], asset))
        directory = self.root / 'test_files'
        if not missing or not directory.is_dir():
            return
        matches = {}
        try:
            for path in directory.iterdir():
                suffix = path.suffix.lower()
                if suffix not in ('.ifc', '.ply') or path.is_symlink() or not path.is_file():
                    continue
                size = path.stat().st_size
                if (suffix, size) in missing:
                    digest = identity(path)['sha256']
                    matches.setdefault((suffix, size, digest), []).append(path.name)
        except OSError as error:
            logging.getLogger(__name__).warning('Could not check legacy upload filenames: %s', error)
            return
        for (suffix, size), entries in missing.items():
            for digest, asset in entries:
                names = matches.get((suffix, size, digest), [])
                if len(names) == 1:
                    asset['filename'] = names[0]

    @staticmethod
    def upload_name(kind, asset):
        if asset.get('filename'):
            return asset['filename']
        digest = asset['manifest']['sourceSha256'] if kind == 'model' else asset['sourceSha256']
        fragments = kind == 'model' and asset['manifest'].get('sourceFormat') == 'fragments'
        label = ('Fragments model' if fragments else 'IFC model') if kind == 'model' else 'Point cloud'
        return f'{label} ({digest[:10]})'

    def current_upload(self, kind):
        if kind == 'model':
            asset = self.project.get('model_assets')
            return (asset['manifest']['modelVersionId'], dict(asset=asset)) if asset else None
        asset = self.project.get('scan_asset')
        if asset:
            return asset['scanVersionId'], dict(asset=asset, summary=self.project['scan_summary'],
                reference=self.project['artifacts'].get('scan') if self.project['scan_summary'] else None)

    def archive_current(self, kind):
        current = self.current_upload(kind)
        if current:
            key, entry = current
            self.project.setdefault('inactive_uploads', {}).setdefault(kind, {})[key] = entry

    def remember_pair(self):
        model = (self.project.get('model_assets') or {}).get('manifest', {}).get('modelVersionId')
        scan = (self.project.get('scan_asset') or {}).get('scanVersionId')
        if model and scan and self.project.get('scan_summary'):
            self.project.setdefault('pair_alignments', {}).setdefault(model, {})[scan] = copy.deepcopy(self.project['alignment'])

    def change_pair(self):
        self.project['active_run'] = None
        revision = self.project['alignment']['revision'] + 1
        model = (self.project.get('model_assets') or {}).get('manifest', {}).get('modelVersionId')
        scan = (self.project.get('scan_asset') or {}).get('scanVersionId')
        saved = self.project.get('pair_alignments', {}).get(model, {}).get(scan)
        offset = (self.project.get('scan_summary') or {}).get('header_offset')
        self.project['alignment'] = copy.deepcopy(saved) if saved else (offset_alignment(offset, revision) if offset else alignment(revision))
        self.project['alignment']['revision'] = revision
        self.refresh_readiness()
        self.job = dict(status='ready' if self.project['status']=='ready' else 'idle', stage='Ready', error=None)

    def set_alignment(self, source=None, target=None):
        with self.guard:
            if self.project and self.project.get('workspace') and self.project['alignment']['confirmed']:
                raise ProjectError('Unlock the scan placement before changing it', 409)
            return super().set_alignment(source, target)

    def set_alignment_matrix(self, matrix):
        with self.guard:
            if self.project and self.project.get('workspace') and self.project['alignment']['confirmed']:
                raise ProjectError('Unlock the scan placement before changing it', 409)
            return super().set_alignment_matrix(matrix)

    def confirm(self):
        with self.guard:
            if not self.project or not self.project.get('workspace'):
                return super().confirm()
            self.idle()
            self.ready()
            if not self.project['alignment']['confirmed']:
                with self.publication():
                    self.project['alignment']['confirmed'] = True
                    self.project['alignment']['revision'] += 1
                    self.save()
            return copy.deepcopy(self.project['alignment'])

    def unlock_alignment(self):
        with self.guard:
            self.idle()
            self.ready()
            if not self.project['alignment']['confirmed']:
                raise ProjectError('Scan placement is already unlocked', 409)
            with self.publication() if self.project.get('workspace') else nullcontext():
                self.project['alignment']['confirmed'] = False
                self.project['alignment']['revision'] += 1
                self.project['active_run'] = None
                self.save()
            return copy.deepcopy(self.project['alignment'])

    def activate_upload(self, project_id, kind, key, expected):
        with self.guard:
            self.active_workspace(project_id)
            self.idle()
            self.check_expected(expected)
            entries = self.project.get('inactive_uploads', {}).get(kind, {})
            if key not in entries:
                raise ProjectError('Saved upload not found or already active', 409)
            with self.publication():
                self.remember_pair()
                entry = entries.pop(key)
                self.archive_current(kind)
                asset = entry['asset']
                if kind == 'model':
                    self.restore_model(asset)
                    self.install_model(asset, self.model)
                else:
                    if not entry['summary'] or not entry['reference']:
                        raise ProjectError('Point cloud was not decoded successfully; upload it again', 409)
                    path = self.validated_artifact(asset['artifact']['artifactId'])
                    self.project['scan_asset'] = asset
                    self.project['scan_summary'] = entry['summary']
                    self.project['artifacts']['scan'] = entry['reference']
                    self.project['sources'].pop('e57', None)
                    self.project.pop('e57_path', None)
                    self.project['scan_path'] = str(path)
                    self.project['sources']['scan'] = identity(path)
                    self.scan = {**entry['summary'], **self.read_arrays(entry['reference'])}
                self.change_pair()
                self.save()
            return dict(active=key)

    def delete_uploads(self, project_id, kind, keys, expected):
        with self.guard:
            self.active_workspace(project_id)
            self.idle()
            self.check_expected(expected)
            current = self.current_upload(kind)
            active = current[0] if current else None
            entries = self.project.get('inactive_uploads', {}).get(kind, {})
            if not keys or len(set(keys)) != len(keys) or any(k != active and k not in entries for k in keys):
                raise ProjectError('Select existing uploads in this project', 409)
            paths = []
            with self.publication():
                pairs = self.project.get('pair_alignments', {})
                for key in keys:
                    entry = current[1] if key == active else entries.pop(key)
                    asset = entry['asset']
                    descriptors = asset['artifacts'].values() if kind == 'model' else [asset['artifact']]
                    for desc in descriptors:
                        asset_id = desc['artifactId']
                        self.project['asset_registry'].pop(asset_id)
                        paths.append('assets/' + asset_id)
                    if kind == 'model':
                        pairs.pop(key, None)
                        versions = self.project.get('model_versions', [])
                        if key in versions:
                            versions.remove(key)
                    else:
                        for placements in pairs.values():
                            placements.pop(key, None)
                        if entry['reference']:
                            self.project['derived_artifacts'].pop(entry['reference'])
                            paths.append(entry['reference'])
                if active in keys:
                    if kind == 'model':
                        self.model = self.project['model_assets'] = self.project['model_summary'] = None
                        self.project['ifc_path'] = ''
                        self.project['sources'].pop('ifc', None)
                        self.project['sources'].pop('fragments', None)
                        self.project.pop('conversion', None)
                    else:
                        self.scan = self.project['scan_asset'] = self.project['scan_summary'] = None
                        self.project['scan_path'] = ''
                        self.project['sources'].pop('scan', None)
                        self.project['sources'].pop('e57', None)
                        self.project.pop('e57_path', None)
                        self.project['artifacts'].pop('scan', None)
                    self.change_pair()
                self.project.setdefault('pending_unlinks', []).extend(paths)
                self.save()
            self.cleanup_removed_uploads()
            return dict(deleted=keys)

    def cleanup_removed_uploads(self):
        # A crash or an open Windows download must not leave the manifest pointing at deleted files.
        pending = []
        for ref in self.project.get('pending_unlinks', ()):
            raw = ref.startswith('assets/') and canonical_id(ref[7:]) and ref[7:] not in self.project['asset_registry']
            scan = ref.startswith('scan-') and ref.endswith('.npz') and canonical_id(ref[5:-4]) and ref not in self.project.get('derived_artifacts', {})
            if not (raw or scan):
                raise ProjectError('Invalid retired upload reference', 409)
            path = self.artifact(ref)
            if path != self.directory / ref:
                raise ProjectError('Invalid retired upload path', 409)
            try:
                path.unlink(missing_ok=True)
            except OSError as error:
                logging.getLogger(__name__).warning('Upload removed; retrying file cleanup on reopen: %s', error)
                pending.append(ref)
        if pending:
            self.project['pending_unlinks'] = pending
        else:
            self.project.pop('pending_unlinks', None)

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
                if limit is not None and size > limit:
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
            replace(path, destination / descriptor['artifactId'])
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
                    self.remember_pair()
                    self.archive_current('scan')
                    self.publish_files([staged])
                    descriptor = staged[1]
                    path = directory / 'assets' / descriptor['artifactId']
                    version = str(uuid4())
                    self.project['scan_asset'] = dict(scanVersionId=version, sourceSha256=descriptor['sha256'], artifact=descriptor,
                        filename=PureWindowsPath(upload.filename).name)
                    self.project['sources'].pop('e57', None)
                    self.project.pop('e57_path', None)
                    self.project['sources']['scan'] = identity(path)
                    self.project['scan_path'] = str(path)
                    self.scan = None
                    self.project['scan_summary'] = None
                    self.project['artifacts'].pop('scan', None)
                    self.project['active_run'] = None
                    self.project['alignment'] = alignment(self.project['alignment']['revision'] + 1)
                    self.refresh_readiness()
                    def work(token):
                        scan = self.import_scan(str(path), progress=self.stage)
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
                                converter=dict(name='BIMvsCloud Gaussian splat PLY decoder', implementation=self.import_scan.__module__+'.'+self.import_scan.__qualname__,
                                    voxel_m=scan.get('voxel_m'), max_points=scan.get('max_points')))
                            self.scan = scan
                            if scan.get('header_offset'):
                                self.project['alignment'] = offset_alignment(scan['header_offset'], self.project['alignment']['revision'] + 1)
                            self.refresh_readiness()
                    result = self.submit('Decoding uploaded splat PLY', work, kind='scan')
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
            # Older manifests have no sourceFormat and are always IFC.
            source_format = manifest.get('sourceFormat', 'ifc')
            if source_format not in self.model_sources:
                raise ValueError('Unsupported model source format')
            keys = self.model_sources[source_format]
            if set(staged) != keys or set(manifest['artifacts']) != keys:
                raise ValueError('Model artifacts do not match the source format')
            for key, (_, descriptor) in staged.items():
                if manifest['artifacts'][key] != {k:descriptor[k] for k in ('sha256','byteLength')}:
                    raise ValueError('Artifact hash or byte length mismatch')
            if manifest['sourceSha256'] != staged[source_format][1]['sha256']:
                raise ValueError('IFC source hash mismatch' if source_format == 'ifc' else 'Fragments source hash mismatch')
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

    def install_model(self, assets, model):
        manifest = assets['manifest']
        source = manifest.get('sourceFormat', 'ifc')
        self.project['model_assets'] = assets
        self.project['sources'].pop('ifc', None)
        self.project['sources'].pop('fragments', None)
        self.project['sources'][source] = identity(self.directory/'assets'/assets['artifacts'][source]['artifactId'])
        self.project['ifc_path'] = self.project['sources']['ifc']['path'] if source == 'ifc' else ''
        self.project['model_summary'] = {k:v for k,v in model.items() if k not in ('vertices','faces','triangle_elements')}
        self.project['model_summary'].update(vertex_count=len(model['vertices']), triangle_count=len(model['faces']))
        self.project['conversion'] = dict(converter='That Open', importer=manifest['importer'], modelToProject=manifest['modelToProject'])
        self.model = model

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
                    self.remember_pair()
                    self.archive_current('model')
                    self.publish_files(staged.values())
                    assets=dict(kind='stored',manifest=manifest,artifacts={k:v[1] for k,v in staged.items()},
                        filename=PureWindowsPath((uploads.get('ifc') or uploads['fragments']).filename or '').name)
                    self.project.setdefault('model_versions',[]).append(manifest['modelVersionId'])
                    self.install_model(assets, model)
                    self.change_pair()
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

    def result_metadata(self, run_id=None):
        with self.guard:
            self.ready()
            run = next((item for item in self.project['runs'] if item['id'] == (run_id or self.project['active_run'])), None)
            if not run or (run_id is None and run['alignment_revision'] != self.project['alignment']['revision']):
                raise ProjectError('No results for the requested run', 404 if run_id else 409)
            excluded = {'artifact', 'elements', 'artifactHashes', 'scanGeometry', 'sources'}
            metadata = {key: value for key, value in run.items() if key not in excluded}
            metadata['sources'] = {key: {field: value[field] for field in ('sha256', 'size')}
                                   for key, value in run.get('sources', {}).items()}
            return metadata

    def result_chunk(self, run_id, offset, limit):
        if not 1 <= limit <= 100_000 or offset < 0:
            raise ProjectError('Result chunk limit must be 1-100000 and offset must be nonnegative')
        with self.guard:
            self.ready()
            run = next((item for item in self.project['runs'] if item['id'] == run_id), None)
            if not run:
                raise ProjectError('Run not found', 404)
            arrays = self.read_arrays(run['artifact'])
            end = min(offset + limit, run['sample_count'])
            if offset >= end:
                raise ProjectError('Result chunk offset is outside the run')
            selection = slice(offset, end)
            chunk = dict(offset=offset, count=end - offset,
                         points=arrays['points'][selection].tolist(),
                         distances_mm=arrays['distances_mm'][selection].tolist(),
                         suspect=arrays['suspect'][selection].astype(bool, copy=False).tolist(),
                         element_indices=arrays['element_indices'][selection].tolist())
            if 'attribution_ambiguous' in arrays:
                chunk['attribution_ambiguous'] = arrays['attribution_ambiguous'][selection].astype(bool, copy=False).tolist()
            return chunk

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
        limit=self.store.request_limit(route)
        if limit is None:
            return await self.app(scope,receive,send)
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
