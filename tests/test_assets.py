from fastapi.testclient import TestClient
from hemyrso.app import create_app


def test_empty_workspace_roundtrip(tmp_path):
    with TestClient(create_app(root=tmp_path), base_url='http://127.0.0.1:8765') as client:
        created = client.post('/api/workspaces', json={'name': 'Workshop'})
        assert created.status_code == 200
        project = created.json()
        assert project['status'] == 'awaiting-assets'
        assert client.get('/api/workspaces').json()[0]['projectId'] == project['projectId']
        opened = client.post('/api/workspaces/' + project['projectId'] + '/open')
        assert opened.status_code == 200
        assert opened.json()['project']['name'] == 'Workshop'
        assert client.get('/api/assets/absent').status_code == 404
        assert client.post('/api/workspaces', json={'name':'../escape'}).status_code == 200
        assert client.get('/api/state', headers={'Origin':'https://evil.test'}).status_code == 403


def test_delete_workspaces(tmp_path):
    from hemyrso.assets import AssetStore
    app = create_app(root=tmp_path)
    store = app.state.store
    root = tmp_path / '.hemyrso' / 'workspaces'
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        one = client.post('/api/workspaces', json={'name': 'One'}).json()['projectId']
        assert upload_model(client, one).status_code == 200
        two = client.post('/api/workspaces', json={'name': 'Two'}).json()['projectId']
        other = AssetStore(tmp_path)
        other.acquire(other.workspace_directory(one))
        assert client.delete('/api/workspaces/' + one).status_code == 409
        other.release()
        assert client.delete('/api/workspaces/' + one).json() == {'projectId': one, 'deleted': True}
        assert not (root / one).exists()
        assert [p['projectId'] for p in client.get('/api/workspaces').json()] == [two]
        assert client.get('/api/state').json()['project']['id'] == two
        store.active_job = object()
        assert client.delete('/api/workspaces/' + two).status_code == 409
        store.active_job = None
        (root / two / 'staging-upload').mkdir()
        assert client.delete('/api/workspaces/' + two).status_code == 409
        (root / two / 'staging-upload').rmdir()
        assert client.get('/api/state').json()['project']['id'] == two
        assert client.delete('/api/workspaces/' + two).status_code == 200
        assert client.get('/api/state').json()['project'] is None
        assert client.get('/api/workspaces').json() == []
        assert list(root.iterdir()) == []
        assert client.delete('/api/workspaces/' + two).status_code == 404
        assert client.delete('/api/workspaces/not-a-uuid').status_code == 404
        assert client.post('/api/workspaces', json={'name': 'Three'}).status_code == 200
import copy
import hashlib
import json
import struct
import numpy as np
import pytest
from test_service import scan, wait


def prepared(project_id):
    positions = np.array([[0.,0,0],[1,0,0],[0,1,0]], dtype='<f8').tobytes()
    mesh = positions + np.array([0,1,2,0], dtype='<u4').tobytes()
    files = dict(ifc=b'IFC', fragments=b'FRAG', mesh=mesh)
    manifest = dict(schemaVersion=1, projectId=project_id, modelVersionId='model-v1',
        sourceSha256=hashlib.sha256(files['ifc']).hexdigest(),
        importer=dict(packages={'web-ifc':'0.0.78'},settings={}),
        sourceUnits=dict(name='metres',metresPerUnit=1), modelToProject=np.eye(4).flatten().tolist(),
        bounds=dict(min=[0,0,0],max=[1,1,0]), elements=[dict(guid='wall-id',type='IfcWall',name='Wall')], warnings=[],
        counts=dict(elements=1,vertices=3,triangles=1,classes={'IfcWall':1}),
        mesh=dict(positions=dict(byteOffset=0,byteLength=72,count=9),indices=dict(byteOffset=72,byteLength=12,count=3),
            triangleElements=dict(byteOffset=84,byteLength=4,count=1),byteOrder='little-endian',coordinateSystem='project-metres-z-up'),
        artifacts={k:dict(sha256=hashlib.sha256(v).hexdigest(),byteLength=len(v)) for k,v in files.items()})
    return manifest, files


def expected(client):
    project=client.get('/api/state').json()['project']
    return dict(projectId=project['id'],modelVersionId=(project['model_assets'] or {}).get('manifest',{}).get('modelVersionId'),
        scanVersionId=(project['scan_asset'] or {}).get('scanVersionId'),alignmentRevision=project['alignment']['revision'])


def upload_model(client, project_id, manifest=None, files=None, name='model.ifc'):
    if manifest is None: manifest,files=prepared(project_id)
    source=manifest.get('sourceFormat','ifc')
    return client.post('/api/model-assets',data=dict(projectId=project_id,manifest=json.dumps(manifest),expected=json.dumps(expected(client))),
        files={k:(name if k==source else k,v,'application/octet-stream') for k,v in files.items()})


def prepared_fragments(project_id):
    # An uploaded .frag is the source and the Fragments artifact at once; there is no IFC.
    manifest, files = prepared(project_id)
    del files['ifc'], manifest['artifacts']['ifc']
    manifest.update(sourceFormat='fragments', modelVersionId='frag-v1', sourceSha256=hashlib.sha256(files['fragments']).hexdigest())
    return manifest, files


def test_fragments_source_model_lifecycle(tmp_path):
    app = create_app(root=tmp_path, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Fragments'}).json()['projectId']
        manifest, files = prepared_fragments(pid)
        response = upload_model(client, pid, manifest, files, 'C:\\exports\\asbuilt.frag')
        assert response.status_code == 200
        assets = response.json()
        assert set(assets['artifacts']) == {'fragments','mesh'} and assets['filename'] == 'asbuilt.frag'
        assert client.get('/api/assets/'+assets['artifacts']['fragments']['artifactId']).content == b'FRAG'
        store = app.state.store
        assert set(store.project['sources']) == {'fragments'} and store.project['ifc_path'] == ''
        assert [v['name'] for v in client.get('/api/state').json()['project']['uploads']['model']] == ['asbuilt.frag']
        assert client.post('/api/scan-assets',data=dict(projectId=pid,expected=json.dumps(expected(client))),
            files={'file':('scan.ply',b'SCAN')}).status_code == 200
        assert wait(client)['job']['status'] == 'ready'
        assert client.get('/api/ifc').status_code == 404
        assert client.post('/api/alignment/confirm',json={'expected':expected(client)}).status_code == 200
        assert client.post('/api/compare',json={'expected':expected(client)}).status_code == 200
        run = wait(client)['project']['active_run']
        result = client.get('/api/results',params={'runId':run}).json()
        assert result['modelVersionId'] == 'frag-v1'
        assert set(result['artifactHashes']) == {'fragments','mesh','scan','decodedScan'}
        assert client.post(f'/api/workspaces/{pid}/open').json()['project']['model_assets'] == assets
        assert upload_model(client, pid, name='as-designed.ifc').status_code == 200
        assert set(store.project['sources']) == {'ifc','scan'}
        assert client.post(f'/api/workspaces/{pid}/uploads/model/activate',json=dict(ids=['frag-v1'],expected=expected(client))).status_code == 200
        assert set(store.project['sources']) == {'fragments','scan'} and store.project['ifc_path'] == ''
        del store.project['model_assets']['filename']
        store.save()
        p = client.post(f'/api/workspaces/{pid}/open').json()['project']
        assert p['uploads']['model'][0]['name'] == 'Fragments model ('+manifest['sourceSha256'][:10]+')'
        assert client.request('DELETE',f'/api/workspaces/{pid}/uploads/model',json=dict(ids=['frag-v1'],expected=expected(client))).status_code == 200
        assert set(store.project['sources']) == {'scan'}


def test_manual_scan_transform_is_revision_checked_and_unconfirmed(tmp_path):
    app = create_app(root=tmp_path, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Manual alignment'}).json()['projectId']
        assert upload_model(client, pid).status_code == 200
        assert client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
            files={'file':('scan.ply',b'SCAN')}).status_code == 200
        assert wait(client)['job']['status'] == 'ready'
        assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 200
        assert client.post('/api/compare', json={'expected':expected(client)}).status_code == 200
        old = wait(client)['project']
        run = old['active_run']
        version = expected(client)
        transform = [[0,-1,0,583751], [1,0,0,6638565], [0,0,1,53], [0,0,0,1]]
        assert client.post('/api/alignment/transform', json={'matrix':transform, 'expected':version}).status_code == 409
        assert client.request('DELETE', '/api/alignment', json={'expected':version}).status_code == 409
        unlocked = client.post('/api/alignment/unlock', json={'expected':version})
        assert unlocked.status_code == 200 and unlocked.json()['matrix'] == old['alignment']['matrix']
        assert client.post('/api/alignment/unlock', json={'expected':version}).status_code == 409
        version = expected(client)
        response = client.post('/api/alignment/transform', json={'matrix':transform, 'expected':version})
        assert response.status_code == 200
        assert response.json()['matrix'] == transform
        assert response.json()['revision'] == version['alignmentRevision'] + 1
        assert response.json()['confirmed'] is False
        state = client.get('/api/state').json()['project']
        assert state['active_run'] is None
        assert client.get('/api/results', params={'runId':run}).status_code == 200
        assert client.post('/api/alignment/transform', json={'matrix':transform, 'expected':version}).status_code == 409
        invalid = [[2,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]
        assert client.post('/api/alignment/transform', json={'matrix':invalid, 'expected':expected(client)}).status_code == 400
        reopened = client.post(f'/api/workspaces/{pid}/open').json()['project']['alignment']
        assert reopened['matrix'] == transform and not reopened['confirmed']


def test_native_boundary_review_and_worker_failure(tmp_path, monkeypatch):
    def boundary_scan(path, progress=None):
        data = scan(path, progress)
        data.update(points=np.array([[.5, -.03, .04]]), sample_count=1, valid_count=1, declared_count=1)
        return data
    app = create_app(root=tmp_path, import_scan=boundary_scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Native boundary'}).json()['projectId']
        assert upload_model(client, pid).status_code == 200
        assert client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
                           files={'file':('scan.ply', b'SCAN')}).status_code == 200
        assert wait(client)['job']['status'] == 'ready'
        assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 200
        assert client.post('/api/compare', json={'expected':expected(client), 'voxel_mm':1}).status_code == 200
        completed = wait(client)
        assert completed['job']['status'] == 'ready', completed
        result = client.get('/api/results').json()
        assert result['engine']['name'] == 'CCCoreLib C2M'
        assert result['element_indices'] == [-1] and result['attribution_ambiguous'] == [True]
        assert result['distances_mm'] == pytest.approx([50], abs=.01)
        finding = client.post('/api/findings', json={'expected':expected(client), 'run_id':result['id'],
            'sample_index':0, 'state':'confirmed', 'notes':'Boundary'}).json()
        assert finding['guid'] is None
        assert client.post(f'/api/workspaces/{pid}/open').status_code == 200
        assert client.get('/api/results').json()['triangle_indices'] == [0]
        monkeypatch.setenv('HEMYRSO_C2M_WORKER', str(tmp_path / 'missing-worker'))
        assert client.post('/api/compare', json={'expected':expected(client)}).status_code == 200
        failed = wait(client)
        assert failed['job']['status'] == 'failed' and 'engine not found' in failed['job']['error']
        assert failed['job']['kind'] == 'comparison'
        assert len(failed['project']['runs']) == 1


def test_automatic_comparison_uses_original_scan_and_persists_provenance(tmp_path, monkeypatch):
    header = ('ply\nformat binary_little_endian 1.0\nelement vertex 3\n'
              'property float x\nproperty float y\nproperty float z\nend_header\n').encode()
    payload = np.array([[.21, .25, .02], [.21, .25, .02], [.218, .25, .02]], dtype='<f4').tobytes()
    app = create_app(root=tmp_path)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Automatic C2M'}).json()['projectId']
        assert upload_model(client, pid).status_code == 200
        assert client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
                           files={'file':('scan.ply', header + payload)}).status_code == 200
        assert wait(client)['project']['scan_summary']['sample_count'] == 1
        assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 200
        assert client.post('/api/compare', json={'expected':expected(client), 'sampling_mode':'automatic',
                                               'max_points':2}).status_code == 400
        assert client.post('/api/compare', json={'expected':expected(client), 'sampling_mode':'automatic'}).status_code == 200
        completed = wait(client)
        assert completed['job']['status'] == 'ready', completed
        result = client.get('/api/results').json()
        assert result['sample_count'] == 3
        assert result['sampling']['mode'] == 'full' and result['voxel_mm'] is None
        assert result['sampling']['source'] == 'original-ply'
        assert result['sampling']['region_count'] == 3 and not result['sampling']['capacity_limited']
        np.testing.assert_allclose(result['distances_mm'], [20, 20, 20], atol=.01)
        assert client.post(f'/api/workspaces/{pid}/open').status_code == 200
        assert client.get('/api/results').json()['sampling'] == result['sampling']
        assert client.post('/api/compare', json={'expected':expected(client), 'sampling_mode':'automatic',
                                               'voxel_mm':1}).status_code == 200
        assert wait(client)['job']['status'] == 'ready'
        sampled = client.get('/api/results').json()
        assert sampled['sample_count'] == 2 and sampled['sampling']['mode'] == 'voxel'
        from hemyrso import c2m
        monkeypatch.setattr(c2m, 'automatic_capacity', lambda *args: dict(
            capacity=2, limiting_resource='memory', available_memory_bytes=1000000,
            temporary_disk_free_bytes=1000000, result_disk_free_bytes=1000000))
        assert client.post('/api/compare', json={'expected':expected(client), 'sampling_mode':'automatic'}).status_code == 200
        failed = wait(client)
        assert failed['job']['status'] == 'failed' and 'insufficient for all selected points' in failed['job']['error']
        assert client.get('/api/results').json()['id'] == sampled['id']


def test_comparison_job_exposes_kind_while_running(tmp_path, monkeypatch):
    from threading import Event
    from hemyrso import geometry

    started, release = Event(), Event()
    original = geometry.compare_native

    def blocked(*args, **kwargs):
        started.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    app = create_app(root=tmp_path, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Progress'}).json()['projectId']
        assert upload_model(client, pid).status_code == 200
        assert client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
                           files={'file':('scan.ply', b'SCAN')}).status_code == 200
        assert wait(client)['job']['status'] == 'ready'
        assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 200
        monkeypatch.setattr(geometry, 'compare_native', blocked)
        try:
            response = client.post('/api/compare', json={'expected':expected(client)})
            assert response.status_code == 200
            assert response.json()['job']['kind'] == 'comparison'
            assert started.wait(5)
            job = client.get('/api/state').json()['job']
            assert job['status'] == 'running' and job['kind'] == 'comparison'
        finally:
            release.set()
        assert wait(client)['job']['status'] == 'ready'


def test_scan_placements_and_locks_follow_model_scan_pair(tmp_path):
    with TestClient(create_app(root=tmp_path, import_scan=scan), base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Placements'}).json()['projectId']
        assert upload_model(client, pid).status_code == 200
        scans = []
        def add_scan(name):
            response = client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
                files={'file':(name, name.encode())})
            assert response.status_code == 200
            assert wait(client)['job']['status'] == 'ready'
            scans.append(response.json()['scanVersionId'])
        def activate(kind, key):
            return client.post(f'/api/workspaces/{pid}/uploads/{kind}/activate',
                json=dict(ids=[key], expected=expected(client)))
        add_scan('first.ply')
        first_matrix = [[1,0,0,12], [0,1,0,3], [0,0,1,4], [0,0,0,1]]
        assert client.post('/api/alignment/transform', json={'matrix':first_matrix, 'expected':expected(client)}).status_code == 200
        before_lock = expected(client)
        assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 200
        assert client.post('/api/alignment/unlock', json={'expected':before_lock}).status_code == 409
        add_scan('second.ply')
        state = client.get('/api/state').json()['project']
        assert [(entry['name'], entry['locked']) for entry in state['uploads']['scan']] == [('second.ply', False), ('first.ply', True)]
        second_matrix = [[1,0,0,20], [0,1,0,0], [0,0,1,0], [0,0,0,1]]
        assert client.post('/api/alignment/transform', json={'matrix':second_matrix, 'expected':expected(client)}).status_code == 200
        previous_revision = expected(client)['alignmentRevision']
        assert activate('scan', scans[0]).status_code == 200
        restored = client.post(f'/api/workspaces/{pid}/open').json()['project']
        assert restored['alignment']['matrix'] == first_matrix and restored['alignment']['confirmed']
        assert restored['alignment']['revision'] > previous_revision
        assert activate('scan', scans[1]).status_code == 200
        restored = client.get('/api/state').json()['project']
        assert restored['alignment']['matrix'] == second_matrix and not restored['alignment']['confirmed']
        second_model, files = prepared(pid)
        second_model['modelVersionId'] = 'model-v2'
        assert upload_model(client, pid, second_model, files).status_code == 200
        assert not client.get('/api/state').json()['project']['alignment']['confirmed']
        assert activate('model', 'model-v1').status_code == 200
        assert client.get('/api/state').json()['project']['alignment']['matrix'] == second_matrix
        assert activate('scan', scans[0]).status_code == 200
        assert client.get('/api/state').json()['project']['alignment']['confirmed']


def test_scan_lock_publication_failure_preserves_state(tmp_path, monkeypatch):
    app = create_app(root=tmp_path, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Lock failure'}).json()['projectId']
        assert upload_model(client, pid).status_code == 200
        assert client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
            files={'file':('scan.ply', b'SCAN')}).status_code == 200
        assert wait(client)['job']['status'] == 'ready'
        before = client.get('/api/state').json()['project']
        def fail():
            raise OSError('disk full')
        with monkeypatch.context() as patch:
            patch.setattr(app.state.store, 'save', fail)
            assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 400
            assert client.get('/api/state').json()['project'] == before
        assert client.post('/api/alignment/confirm', json={'expected':expected(client)}).status_code == 200
        before = client.get('/api/state').json()['project']
        with monkeypatch.context() as patch:
            patch.setattr(app.state.store, 'save', fail)
            assert client.post('/api/alignment/unlock', json={'expected':expected(client)}).status_code == 400
            assert client.get('/api/state').json()['project'] == before


def test_upload_library_selection_and_deletion(tmp_path):
    app = create_app(root=tmp_path, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        other = client.post('/api/workspaces', json={'name':'Other'}).json()['projectId']
        pid = client.post('/api/workspaces', json={'name':'Library'}).json()['projectId']
        base = f'/api/workspaces/{pid}'
        def mutate(kind, ids, activate=False, version=None):
            return client.request('POST' if activate else 'DELETE', f'{base}/uploads/{kind}' + ('/activate' if activate else ''),
                json=dict(ids=ids, expected=version or expected(client)))
        def reopen():
            return client.post(base + '/open').json()['project']
        first = upload_model(client, pid, name='West wing.ifc').json()
        second, files = prepared(pid)
        second['modelVersionId'] = 'model-v2'
        second['elements'][0]['name'] = 'East wall'
        assert upload_model(client, pid, second, files, 'East wing.ifc').status_code == 200
        scans = []
        for filename in ['day.ply','night.ply']:
            response = client.post('/api/scan-assets',data=dict(projectId=pid,expected=json.dumps(expected(client))),
                files={'file':(filename,filename.encode())})
            scans.append(response.json()['scanVersionId'])
            assert wait(client)['job']['status'] == 'ready'
        p = reopen()
        assert 'inactive_uploads' not in p
        assert [(v['name'],v['active']) for v in p['uploads']['model']] == [('East wing.ifc',True),('West wing.ifc',False)]
        assert [(v['id'],v['name']) for v in p['uploads']['scan']] == list(zip(reversed(scans), ['night.ply','day.ply']))
        stale = expected(client)
        assert mutate('model',['model-v1'],activate=True).status_code == 200
        assert mutate('scan',scans,version=stale).status_code == 409
        assert mutate('scan',[scans[0]],activate=True).status_code == 200
        assert client.get('/api/geometry').json()['model']['elements'][0]['name'] == 'Wall'
        assert client.get('/api/assets/'+reopen()['scan_asset']['artifact']['artifactId']).content == b'day.ply'
        assert client.post('/api/alignment/confirm',json={'expected':expected(client)}).status_code == 200
        assert client.post('/api/compare',json={'expected':expected(client)}).status_code == 200
        p = wait(client)['project']
        run = p['active_run']
        assert client.request('DELETE', f'/api/workspaces/{other}/uploads/scan',
            json=dict(ids=scans,expected=expected(client))).status_code == 409
        assert mutate('scan',[scans[0],'missing']).status_code == 409
        assert mutate('model',['model-v2']).status_code == 200
        assert reopen()['active_run'] == run
        assert mutate('scan',scans).status_code == 200
        p = reopen()
        assert p['uploads']['scan'] == [] and p['scan_asset'] is None
        assert p['active_run'] is None and not p['alignment']['confirmed']
        assert p['model_assets'] == first
        assert client.get('/api/results',params={'runId':run}).json()['scanVersionId'] == scans[0]
        assert not list(app.state.store.directory.glob('scan-*.npz'))
        assert mutate('model',['model-v1']).status_code == 200
        assert reopen()['uploads'] == {'model':[], 'scan':[]}
        assert not list((app.state.store.directory / 'assets').iterdir())


def test_legacy_model_name_and_failed_bulk_removal(tmp_path, monkeypatch):
    app = create_app(root=tmp_path)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces',json={'name':'Legacy'}).json()['projectId']
        asset = upload_model(client,pid).json()
        store = app.state.store
        del store.project['model_assets']['filename']
        store.save()
        before = client.post(f'/api/workspaces/{pid}/open').json()['project']
        assert before['uploads']['model'][0]['name'] == 'IFC model ('+asset['manifest']['sourceSha256'][:10]+')'
        def fail():
            raise OSError('disk full')
        monkeypatch.setattr(store,'save',fail)
        response = client.request('DELETE',f'/api/workspaces/{pid}/uploads/model',json=dict(ids=['model-v1'], expected=expected(client)))
        assert response.status_code == 400
        assert client.get('/api/state').json()['project'] == before
        assert client.get('/api/assets/'+asset['artifacts']['ifc']['artifactId']).content == b'IFC'


def test_converter_scalar_xyz_buffer_count(tmp_path):
    """Match the real TypeScript producer: nine float64 scalars = three vertices."""
    with TestClient(create_app(root=tmp_path), base_url='http://127.0.0.1:8765') as client:
        project_id = client.post('/api/workspaces', json={'name': 'Scalar XYZ'}).json()['projectId']
        manifest, files = prepared(project_id)
        manifest['mesh']['positions']['count'] = 9
        response = upload_model(client, project_id, manifest, files)
        assert response.status_code == 200, response.text


def test_legacy_upload_names_require_unique_content_match(tmp_path):
    app = create_app(root=tmp_path, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        pid = client.post('/api/workspaces', json={'name':'Legacy names'}).json()['projectId']
        upload_model(client, pid)
        client.post('/api/scan-assets', data=dict(projectId=pid, expected=json.dumps(expected(client))),
            files={'file':('recorded.ply', b'SCAN')})
        wait(client)
        store = app.state.store
        del store.project['model_assets']['filename']
        del store.project['scan_asset']['filename']
        store.save()
        original = expected(client)
        inputs = tmp_path / 'test_files'
        inputs.mkdir()
        for name, data in [('Wrong.ifc', b'BAD'), ('Wing.IFC', b'IFC'), ('Day.ply', b'SCAN'), ('Copy.ply', b'SCAN')]:
            (inputs / name).write_bytes(data)
        def reopen():
            return client.post(f'/api/workspaces/{pid}/open').json()['project']['uploads']
        first = reopen()
        assert first['model'][0]['name'] == 'Wing.IFC'
        assert first['scan'][0]['name'].startswith('Point cloud (')
        (inputs / 'Wing.IFC').unlink()
        (inputs / 'Copy.ply').unlink()
        second = reopen()
        assert second['model'][0]['name'] == 'Wing.IFC' and second['scan'][0]['name'] == 'Day.ply'
        assert expected(client) == original


@pytest.mark.parametrize('scan_first',[True,False])
def test_upload_roundtrip_and_comparison(tmp_path, scan_first):
    def planes(path, progress=None):
        data=scan(path,progress)
        data.update(points=np.array([[.1,.1,0],[.2,.2,.01],[.3,.3,.04]]),sample_count=3,valid_count=3,declared_count=3)
        return data
    with TestClient(create_app(root=tmp_path,import_scan=planes),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Planes'}).json()['projectId']
        def upload_scan():
            response=client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')})
            assert response.status_code==200,response.text
            assert wait(client)['job']['status']=='ready'
        if scan_first: upload_scan()
        response=upload_model(client,project_id)
        assert response.status_code==200,response.text
        assets=response.json()
        assert assets['kind']=='stored'
        assert client.get('/api/assets/'+assets['artifacts']['fragments']['artifactId']).content==b'FRAG'
        if not scan_first: upload_scan()
        assert client.get('/api/state').json()['project']['status']=='ready'
        assert client.post('/api/alignment/confirm',json={}).status_code==409
        assert client.post('/api/alignment/confirm',json={'expected':expected(client)}).status_code==200
        assert client.post('/api/compare',json={'expected':expected(client),'voxel_mm':1}).status_code==200
        assert wait(client)['job']['status']=='ready'
        result=client.get('/api/results').json()
        assert result['suspect']==[False,False,True]
        assert result['distances_mm']==pytest.approx([0,10,40],abs=1)
        assert result['modelVersionId']=='model-v1'
        metadata=client.get(f"/api/results/{result['id']}/metadata")
        assert metadata.status_code==200
        assert metadata.json()['sample_count']==3 and 'points' not in metadata.json()
        first=client.get(f"/api/results/{result['id']}/chunks",params={'offset':0,'limit':2}).json()
        second=client.get(f"/api/results/{result['id']}/chunks",params={'offset':2,'limit':2}).json()
        assert first['count']==2 and first['distances_mm']==pytest.approx([0,10],abs=1)
        assert second['offset']==2 and second['count']==1 and second['suspect']==[True]
        assert client.get(f"/api/results/{result['id']}/chunks",params={'offset':0,'limit':100001}).status_code==400
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==200
        assert client.get('/api/state').json()['project']['model_assets']==assets


@pytest.mark.parametrize('failure',['nan','index','hash','length','guid','missing-guid','layout',
    'missing-ifc','unknown-format','fragments-hash','fragments-with-ifc'])
def test_invalid_model_never_published(tmp_path,failure):
    with TestClient(create_app(root=tmp_path),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Invalid'}).json()['projectId']
        manifest,files=prepared_fragments(project_id) if failure.startswith('fragments') else prepared(project_id)
        if failure=='missing-ifc': del files['ifc']
        if failure=='unknown-format': manifest['sourceFormat']='rvt'
        if failure=='fragments-hash': manifest['sourceSha256']=hashlib.sha256(b'IFC').hexdigest()
        if failure=='fragments-with-ifc': files['ifc']=b'IFC'; manifest['artifacts']['ifc']=dict(sha256=hashlib.sha256(b'IFC').hexdigest(),byteLength=3)
        if failure=='nan': files['mesh']=struct.pack('<d',float('nan'))+files['mesh'][8:]
        if failure=='index': files['mesh']=files['mesh'][:72]+struct.pack('<I',9)+files['mesh'][76:]
        if failure in ('nan','index'): manifest['artifacts']['mesh']['sha256']=hashlib.sha256(files['mesh']).hexdigest()
        if failure=='hash': manifest['sourceSha256']='0'*64
        if failure=='length': manifest['artifacts']['mesh']['byteLength']+=1
        if failure=='guid': manifest['elements']*=2;manifest['counts']['elements']=2
        if failure=='missing-guid': manifest['elements'][0]['guid']=''
        if failure=='layout': manifest['mesh']['indices']['byteOffset']=0
        assert upload_model(client,project_id,manifest,files).status_code==400
        state=client.get('/api/state').json()['project']
        assert state['model_assets'] is None
        assert state['status']=='awaiting-assets'
        assert not list((tmp_path/'.hemyrso'/'workspaces'/project_id).glob('staging-*'))

def test_limits_stale_versions_and_project_isolation(tmp_path):
    app=create_app(root=tmp_path,import_scan=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'One'}).json()['projectId']
        old=expected(client)
        app.state.store.model_limit=2
        response=upload_model(client,project_id)
        assert response.status_code==413
        assert client.get('/api/state').json()['project']['model_assets'] is None
        app.state.store.model_limit=None
        assets=upload_model(client,project_id).json()
        assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(old)),files={'file':('x.ply',b'SCAN')}).status_code==409
        artifact_id=assets['artifacts']['mesh']['artifactId']
        other=client.post('/api/workspaces',json={'name':'Two'}).json()['projectId']
        assert client.get('/api/assets/'+artifact_id).status_code==404
        assert upload_model(client,project_id).status_code==409
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==200
        assert client.get('/api/assets/'+artifact_id).status_code==200
        # Metadata-only spoofing cannot escape the server registry.
        manifest,files=prepared(project_id)
        manifest['artifacts']['mesh']['path']='../../elsewhere'
        assert upload_model(client,project_id,manifest,files).status_code==400
        assert client.get('/api/assets/../../requirements.txt').status_code!=200
        assert client.get('/api/assets/missing').status_code==404


def test_tampered_fragment_reopen_rejected(tmp_path):
    app=create_app(root=tmp_path)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Tamper'}).json()['projectId']
        assets=upload_model(client,project_id).json()
        artifact_id=assets['artifacts']['fragments']['artifactId']
        (app.state.store.directory/'assets'/artifact_id).write_bytes(b'FAIL')
        assert client.get('/api/assets/'+artifact_id).status_code==409
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==409


def test_scan_failure_retry_preserves_model(tmp_path):
    attempts=[]
    def retry(path,progress=None):
        attempts.append(path)
        if len(attempts)==1: raise ValueError('decoder failed')
        return scan(path,progress)
    with TestClient(create_app(root=tmp_path,import_scan=retry),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Retry'}).json()['projectId']
        assets=upload_model(client,project_id).json()
        for status in ['failed','ready']:
            assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')}).status_code==200
            assert wait(client)['job']['status']==status
            assert client.get('/api/state').json()['project']['model_assets']==assets
        assert client.get('/api/state').json()['project']['status']=='ready'


def test_scan_header_offset_proposes_unconfirmed_placement(tmp_path):
    offset=[583751.2176079703,6638565.723638463,53.75873123214562]
    def placed(path,progress=None):
        return dict(scan(path,progress),header_offset=offset)
    with TestClient(create_app(root=tmp_path,import_scan=placed),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Offset'}).json()['projectId']
        before=expected(client)['alignmentRevision']
        assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')}).status_code==200
        assert wait(client)['job']['status']=='ready'
        aligned=client.get('/api/state').json()['project']['alignment']
        assert aligned['confirmed'] is False and aligned['revision']>before+1
        assert aligned['source']=='ply-header-offset' and aligned['offset']==offset
        assert np.array_equal(np.asarray(aligned['matrix'])[:3,3],offset) and np.array_equal(np.asarray(aligned['matrix'])[:3,:3],np.eye(3))
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==200
        assert client.get('/api/state').json()['project']['alignment']==aligned


def test_aborted_stage_and_replacement_during_upload(tmp_path):
    import asyncio
    from hemyrso.assets import AssetStore
    from hemyrso.projects import ProjectError
    store=AssetStore(tmp_path)
    one=store.create_workspace('One')['projectId']
    version=dict(projectId=one,modelVersionId=None,scanVersionId=None,alignmentRevision=0)
    class BrokenUpload:
        async def read(self,size): raise RuntimeError('client disconnected')
        async def close(self): pass
    with pytest.raises(RuntimeError,match='disconnected'):
        asyncio.run(store.upload_scan(one,BrokenUpload(),version))
    directory=store.directory
    assert not list(directory.glob('staging-*'))
    class ReplacedUpload:
        first=True
        async def read(self,size):
            if self.first:
                self.first=False
                store.create_workspace('Replacement')
                return b'SCAN'
            return b''
        async def close(self): pass
    with pytest.raises(ProjectError,match='different active'):
        asyncio.run(store.upload_scan(one,ReplacedUpload(),version))
    assert store.project['name']=='Replacement'
    assert not store.project['asset_registry']
    assert not list(directory.glob('staging-*'))
    store.close()


def test_explicit_static_directory_and_legacy_default(tmp_path):
    legacy=tmp_path/'frontend'/'dist';legacy.mkdir(parents=True)
    native=tmp_path/'web'/'dist';native.mkdir(parents=True)
    (legacy/'index.html').write_text('legacy')
    (native/'index.html').write_text('native')
    with TestClient(create_app(root=tmp_path),base_url='http://127.0.0.1:8765') as client:
        assert client.get('/').text=='legacy'
    with TestClient(create_app(root=tmp_path,static_directory='web/dist'),base_url='http://127.0.0.1:8765') as client:
        assert client.get('/').text=='native'
        assert client.get('/%2e%2e/manifest.json').status_code==404

def test_upload_body_limit_and_bad_json(tmp_path):
    app=create_app(root=tmp_path)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Bounded'}).json()['projectId']
        # IFC/Fragments uploads are unlimited by default: an 8 GiB declared body passes both size guards.
        assert client.get('/api/state').json()['limits']['modelBytes'] is None
        unlimited=client.post('/api/model-assets',content=b'x',headers={'Content-Length':str(8*1024**3),'Content-Type':'multipart/form-data; boundary=x'})
        assert unlimited.status_code!=413,unlimited.text
        assert client.get('/api/state').json()['limits']['scanBytes'] is None
        unlimited_scan=client.post('/api/scan-assets',content=b'x',headers={'Content-Length':str(8*1024**3),'Content-Type':'multipart/form-data; boundary=x'})
        assert unlimited_scan.status_code!=413,unlimited_scan.text
        app.state.store.scan_limit=3
        assert client.post('/api/scan-assets',content=b'x',headers={'Content-Length':'10000000','Content-Type':'multipart/form-data; boundary=x'}).status_code==413
        assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected='[]'),files={'file':('x.ply',b'1')}).status_code==400
        rejected=client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'1')})
        assert rejected.status_code==400 and 'ply' in rejected.json()['detail']


def test_run_history_provenance_and_finding_export(tmp_path):
    app=create_app(root=tmp_path,import_scan=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'History'}).json()['projectId']
        upload_model(client,project_id)
        client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')})
        wait(client)
        client.post('/api/alignment/confirm',json={'expected':expected(client)})
        client.post('/api/compare',json={'expected':expected(client)})
        wait(client)
        result=client.get('/api/results').json()
        assert result['converter']['converter']=='That Open'
        assert result['artifactHashes']['decodedScan']==result['scanGeometry']['sha256']
        assert result['scanGeometry']['arrays']['points']['shape']==[2,3]
        assert result['scanGeometry']['converter']['name']=='BIMvsCloud Gaussian splat PLY decoder'
        assert result['artifactHashes']['mesh']==prepared(project_id)[0]['artifacts']['mesh']['sha256']
        finding=client.post('/api/findings',json=dict(sample_index=0,state='confirmed',notes='check',run_id=result['id'],expected=expected(client)))
        assert finding.status_code==200,finding.text
        assert finding.json()['modelVersionId']=='model-v1'
        export=client.get('/api/export.csv')
        assert export.status_code==200,export.text
        assert 'model-v1' in export.text
        old=expected(client)
        assert client.post('/api/alignment/unlock',json={'expected':old}).status_code==200
        assert client.request('DELETE','/api/alignment',json={'expected':expected(client)}).status_code==200
        assert client.post('/api/alignment/confirm',json={'expected':old}).status_code==409
        assert client.get('/api/results').status_code==409
        assert client.get('/api/results',params={'runId':result['id']}).json()['distances_mm']==result['distances_mm']
        state=client.get('/api/state').json()
        assert 'path' not in state['project']['runs'][0]['sources']['ifc']
        assert client.post('/api/workspaces/'+project_id+'/open').json()['project']['findings'][0]['modelVersionId']=='model-v1'

def test_chunked_upload_body_is_bounded(tmp_path):
    app=create_app(root=tmp_path)
    app.state.store.scan_limit=1
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        response=client.post('/api/scan-assets',content=iter([b'--X\r\nContent-Disposition: form-data; name="file"; filename="x.ply"\r\n\r\n',b'x'*(1024*1024+2),b'\r\n--X--\r\n']),headers={'Content-Type':'multipart/form-data; boundary=X'})
        assert response.status_code==413,response.text

def test_publication_failure_rolls_back_ready_manifest(tmp_path,monkeypatch):
    app=create_app(root=tmp_path)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Atomic'}).json()['projectId']
        store=app.state.store
        def broken_save(): raise OSError('disk full')
        monkeypatch.setattr(store,'save',broken_save)
        response=upload_model(client,project_id)
        assert response.status_code==400
        assert store.project['model_assets'] is None
        assert store.project['status']=='awaiting-assets'
        assert not store.project['asset_registry']
        manifest=json.loads((store.directory/'manifest.json').read_text())
        assert manifest['model_assets'] is None


def test_model_version_cannot_be_reused(tmp_path):
    with TestClient(create_app(root=tmp_path),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Versions'}).json()['projectId']
        assert upload_model(client,project_id).status_code==200
        assert upload_model(client,project_id).status_code==409

def test_mesh_change_during_comparison_never_publishes(tmp_path,monkeypatch):
    from hemyrso import geometry
    app=create_app(root=tmp_path,import_scan=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Changed mesh'}).json()['projectId']
        assets=upload_model(client,project_id).json()
        client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')})
        wait(client)
        client.post('/api/alignment/confirm',json={'expected':expected(client)})
        original=geometry.compare_native
        def changed(*args,**kwargs):
            path=app.state.store.directory/'assets'/assets['artifacts']['mesh']['artifactId']
            path.write_bytes(b'X'*path.stat().st_size)
            return original(*args,**kwargs)
        monkeypatch.setattr(geometry,'compare_native',changed)
        client.post('/api/compare',json={'expected':expected(client)})
        state=wait(client)
        assert state['job']['status']=='failed'
        assert state['project']['runs']==[]

def test_reopen_cleans_interrupted_staging(tmp_path):
    app=create_app(root=tmp_path)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Interrupted'}).json()['projectId']
        staged=app.state.store.directory/'staging-interrupted'
        staged.mkdir();(staged/'partial').write_bytes(b'partial')
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==200
        assert not staged.exists()

def ready_workspace(client):
    project_id=client.post('/api/workspaces',json={'name':'Reviewed'}).json()['projectId']
    assert upload_model(client,project_id).status_code==200
    assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')}).status_code==200
    assert wait(client)['job']['status']=='ready'
    assert client.post('/api/alignment/confirm',json={'expected':expected(client)}).status_code==200
    return project_id


def run_comparison(client,tolerance=20):
    response=client.post('/api/compare',json={'expected':expected(client),'tolerance_mm':tolerance})
    assert response.status_code==200,response.text
    assert wait(client)['job']['status']=='ready'
    return client.get('/api/results').json()


def test_findings_require_reviewed_active_run_and_allow_historical_patch(tmp_path):
    with TestClient(create_app(root=tmp_path,import_scan=scan),base_url='http://127.0.0.1:8765') as client:
        ready_workspace(client)
        first=run_comparison(client)
        body=dict(sample_index=0,state='confirmed',notes='first',expected=expected(client))
        assert client.post('/api/findings',json=body).status_code==409
        saved=client.post('/api/findings',json={**body,'run_id':first['id']}).json()
        second=run_comparison(client,5)
        assert expected(client)==body['expected']
        assert first['id']!=second['id']
        assert client.post('/api/findings',json={**body,'run_id':first['id']}).status_code==409
        assert client.post('/api/findings',json={**body,'run_id':second['id']}).json()['run_id']==second['id']
        assert client.post('/api/alignment/unlock',json={'expected':expected(client)}).status_code==200
        assert client.request('DELETE','/api/alignment',json={'expected':expected(client)}).status_code==200
        patched=client.patch('/api/findings/'+saved['id'],json=dict(state='dismissed',notes='history',expected=expected(client)))
        assert patched.status_code==200
        assert patched.json()['run_id']==first['id']


@pytest.mark.parametrize('phase',['reopen','compare'])
def test_decoded_scan_tamper_rejected(tmp_path,phase):
    app=create_app(root=tmp_path,import_scan=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=ready_workspace(client)
        store=app.state.store
        np.savez_compressed(store.artifact(store.project['artifacts']['scan']),points=np.array([[.1,.1,9.]]))
        if phase=='reopen':
            assert client.post('/api/workspaces/'+project_id+'/open').status_code==409
        else:
            client.post('/api/compare',json={'expected':expected(client)})
            state=wait(client)
            assert state['job']['status']=='failed'
            assert state['project']['runs']==[]


def test_run_array_directory_tamper_rejected(tmp_path):
    app=create_app(root=tmp_path,import_scan=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=ready_workspace(client)
        result=run_comparison(client)
        store=app.state.store
        (store.artifact(store.project['runs'][0]['artifact']) / 'distances_mm.npy').write_bytes(b'changed')
        assert client.get('/api/results',params={'runId':result['id']}).status_code==409
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==409

@pytest.mark.parametrize('invalid',['shape','count','nonfinite'])
def test_invalid_decoded_geometry_never_ready(tmp_path,invalid):
    def decoder(path,progress=None):
        data=scan(path,progress)
        if invalid=='shape': data['points']=np.array([.1,.2,.3])
        if invalid=='count': data['sample_count']=9
        if invalid=='nonfinite': data['points'][0,0]=np.nan
        return data
    with TestClient(create_app(root=tmp_path,import_scan=decoder),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Invalid decoded'}).json()['projectId']
        upload_model(client,project_id)
        client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.ply',b'SCAN')})
        state=wait(client)
        assert state['job']['status']=='failed'
        assert state['project']['status']=='awaiting-assets'
        assert state['project']['scan_summary'] is None


def test_restored_scan_metadata_count_checked(tmp_path):
    app=create_app(root=tmp_path,import_scan=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=ready_workspace(client)
        store=app.state.store
        store.project['scan_summary']['sample_count']+=1
        store.save()
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==409
