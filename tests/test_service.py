import csv
import io
import json
import threading
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from hemyrso.app import create_app


def model(path, progress=None):
    return dict(vertices=np.array([[0., 0, 0], [1, 0, 0], [0, 1, 0]]), faces=np.array([[0, 1, 2]]),
                triangle_elements=np.array([0]), elements=[dict(guid='wall-id', type='IfcWall', name='Wall')],
                bounds=[[0, 0, 0], [1, 1, 0]], warnings=[])


def scan(path, progress=None):
    return dict(points=np.array([[.2, .2, .04], [.3, .3, .01]]), bounds=[[0, 0, 0], [1, 1, 1]],
                stations=[dict(index=0, declared=2, valid=2)], sample_count=2, valid_count=2,
                declared_count=2, excluded_count=0, voxel_m=.02, max_points=250000, warnings=[])


def wait(client):
    for _ in range(500):
        state = client.get('/api/state').json()
        if state['job']['status'] != 'running':
            return state
        time.sleep(.01)
    import faulthandler
    faulthandler.dump_traceback()
    pytest.fail('job did not finish: ' + repr(state))


@pytest.fixture
def setup(tmp_path):
    ifc, e57 = tmp_path / 'm.ifc', tmp_path / 's.ply'
    ifc.write_text('model')
    e57.write_text('scan')
    args = dict(ifc_path=str(ifc), scan_path=str(e57), output_dir=str(tmp_path / 'project'))
    app = create_app(root=tmp_path, import_ifc=model, import_scan=scan)
    with TestClient(app, base_url='http://127.0.0.1:8765') as client:
        yield client, args, app


def imported(client, args):
    assert client.post('/api/project', json=args).status_code == 200
    state = wait(client)
    assert state['job']['status'] == 'ready', state
    return state


def test_scan_preview_does_not_serialize_model_geometry(setup):
    client, args, app = setup
    imported(client, args)
    class UnserializableModel:
        def __getitem__(self, key):
            raise AssertionError('Scan preview must not access the model mesh')
    app.state.store.model = UnserializableModel()
    response = client.get('/api/geometry', params={'include_model': 'false'})
    assert response.status_code == 200
    preview = response.json()
    assert set(preview) == {'scan', 'alignment'}
    assert preview['scan']['points'] == [[.2, .2, .04], [.3, .3, .01]]
    assert preview['scan']['preview_count'] == 2
    assert preview['alignment']['confirmed'] is False


def test_import_compare_findings_reopen_and_export(setup):
    client, args, app = setup
    state = imported(client, args)
    assert state['project']['scan_summary']['sample_count'] == 2
    geometry = client.get('/api/geometry').json()
    assert geometry['scan']['preview_count'] == 2
    assert client.post('/api/compare', json={}).status_code == 409
    assert client.post('/api/alignment/confirm').json()['confirmed'] is True
    assert client.post('/api/compare', json={}).status_code == 200
    assert wait(client)['job']['status'] == 'ready'
    result = client.get('/api/results').json()
    assert result['suspect'] == [True, False]
    assert result['distances_mm'] == pytest.approx([40, 10])
    note = '=SUM(1,2), "check"\nnext'
    finding = client.post('/api/findings', json=dict(sample_index=0, state='confirmed', notes=note)).json()
    assert finding['location'] == [.2, .2, .04]
    assert finding['guid'] == 'wall-id'
    export = client.get('/api/export.csv')
    assert export.headers['content-disposition'] == 'attachment; filename="bimvscloud-findings.csv"'
    rows = list(csv.DictReader(io.StringIO(export.text)))
    assert rows[0]['notes'] == "'" + note
    assert float(rows[0]['distance_mm']) == pytest.approx(40, abs=.01)
    assert client.delete('/api/alignment').status_code == 200
    assert client.get('/api/results').status_code == 409
    reopened = client.post('/api/project/open', json={'output_dir': args['output_dir']})
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()['project']['findings'][0]['run_id'] == result['id']
    assert len(reopened.json()['project']['runs']) == 1
    updated = client.patch('/api/findings/' + finding['id'], json=dict(state='dismissed', notes='clutter')).json()
    assert updated['run_id'] == result['id']
    assert len(list(csv.DictReader(io.StringIO(client.get('/api/export.csv').text)))) == 0
    assert len(list(csv.DictReader(io.StringIO(client.get('/api/export.csv?include_all=true').text)))) == 1


def test_project_readiness_is_independent_of_comparison_job(setup):
    client, args, app = setup
    imported(client, args)
    # Comparison failure does not invalidate the imported geometry. The UI needs
    # this distinction to retain the viewer and enable another comparison.
    for job_status in ('ready', 'running', 'failed'):
        with app.state.store.guard:
            app.state.store.job = dict(status=job_status, stage='Comparing', error=None)
        state = client.get('/api/state').json()
        assert state['project']['status'] == 'ready'
        assert state['job']['status'] == job_status
        assert client.get('/api/geometry').status_code == 200


def test_stale_sources_invalidated_by_hash(setup):
    client, args, app = setup
    imported(client, args)
    from pathlib import Path
    Path(args['ifc_path']).write_text('changed')
    response = client.post('/api/project/open', json={'output_dir': args['output_dir']})
    assert response.status_code == 409
    assert 'source' in response.json()['detail'].lower()
    assert client.get('/api/geometry').status_code == 409
    assert json.loads((Path(args['output_dir']) / 'manifest.json').read_text())['status'] == 'invalid'


def test_security_validation_and_artifact_escape(setup, tmp_path):
    client, args, app = setup
    assert client.get('/api/state', headers={'Host': 'evil.test'}).status_code == 403
    assert client.get('/api/state', headers={'Host': '127.0.0.1:8765/evil'}).status_code == 403
    assert client.post('/api/project', json=args, headers={'Origin': 'https://evil.test'}).status_code == 403
    assert client.get('/api/state', headers={'Origin': 'http://localhost:9999'}).status_code == 403
    assert client.post('/api/project', json={**args, 'ifc_path': '../absent.ifc'}).status_code == 400
    imported(client, args)
    assert client.post('/api/compare', json={'tolerance_mm': -1}).status_code == 400
    assert client.post('/api/alignment', json={'source_points': [[0, 0, 0]] * 3, 'target_points': [[0, 0, 0]] * 3}).status_code == 400
    from pathlib import Path
    manifest_path = Path(args['output_dir']) / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['artifacts']['model'] = '../outside.npz'
    manifest_path.write_text(json.dumps(manifest))
    assert client.post('/api/project/open', json={'output_dir': args['output_dir']}).status_code == 400
    assert client.post('/api/alignment/confirm').status_code == 409


def test_one_job_and_project_lock(tmp_path):
    entered, release = threading.Event(), threading.Event()
    def blocked(path, progress=None):
        entered.set()
        release.wait(5)
        return model(path, progress)
    for name in ['m.ifc', 's.ply']:
        (tmp_path / name).write_text('x')
    args = dict(ifc_path='m.ifc', scan_path='s.ply', output_dir='out')
    with TestClient(create_app(root=tmp_path, import_ifc=blocked, import_scan=scan), base_url='http://127.0.0.1:8765') as client:
        assert client.post('/api/project', json=args).status_code == 200
        assert entered.wait(2)
        assert client.get('/api/state').json()['job']['status'] == 'running'
        assert client.post('/api/project', json=args).status_code == 409
        assert client.post('/api/alignment/confirm').status_code == 409
        with TestClient(create_app(root=tmp_path), base_url='http://127.0.0.1:8765') as second:
            assert second.post('/api/project/open', json={'output_dir': 'out'}).status_code == 409
        release.set()
        assert wait(client)['job']['status'] == 'ready'


def test_interrupted_reopen(setup):
    client, args, app = setup
    imported(client, args)
    from pathlib import Path
    path = Path(args['output_dir']) / 'manifest.json'
    manifest = json.loads(path.read_text())
    manifest['job'] = dict(status='running', stage='Decoding', error=None, kind='comparison')
    manifest['status'] = 'importing'
    path.write_text(json.dumps(manifest))
    response = client.post('/api/project/open', json={'output_dir': args['output_dir']})
    assert response.status_code == 200
    assert response.json()['job']['status'] == 'interrupted'
    assert response.json()['job']['kind'] == 'comparison'
    assert client.get('/api/geometry').status_code == 409


def test_live_source_change_invalidates_active_geometry(setup):
    client, args, app = setup
    imported(client, args)
    from pathlib import Path
    Path(args['scan_path']).write_text('replacement scan')
    assert client.get('/api/geometry').status_code == 409
    assert client.post('/api/alignment/confirm').status_code == 409


def test_alignment_revision_and_runs_are_immutable(setup):
    client, args, app = setup
    imported(client, args)
    points = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]
    solved = client.post('/api/alignment', json=dict(source_points=points, target_points=points)).json()
    assert solved['revision'] == 1
    assert not solved['confirmed']
    client.post('/api/alignment/confirm')
    client.post('/api/compare', json={})
    wait(client)
    first = client.get('/api/results').json()
    client.post('/api/compare', json=dict(tolerance_mm=50))
    wait(client)
    second = client.get('/api/results').json()
    assert second['id'] != first['id']
    assert second['suspect'] == [False, False]
    runs = client.get('/api/state').json()['project']['runs']
    assert runs[0]['tolerance_mm'] == 20
    assert runs[1]['tolerance_mm'] == 50
    assert client.post('/api/findings', json=dict(sample_index=9, state='confirmed')).status_code == 400
    assert client.post('/api/compare', content='{"tolerance_mm": NaN}', headers={'Content-Type': 'application/json'}).status_code == 400


def test_failed_import_reports_stage_and_error(tmp_path):
    def failure(path, progress=None):
        progress('Converting test model')
        raise ValueError('No usable IFC triangle geometry')
    for name in ['m.ifc', 's.ply']:
        (tmp_path / name).write_text('x')
    with TestClient(create_app(root=tmp_path, import_ifc=failure), base_url='http://127.0.0.1:8765') as client:
        assert client.post('/api/project', json=dict(ifc_path='m.ifc', scan_path='s.ply', output_dir='out')).status_code == 200
        state = wait(client)
        assert state['job']['status'] == 'failed'
        assert state['job']['stage'] == 'Converting test model'
        assert 'No usable IFC' in state['job']['error']
        assert client.get('/api/geometry').status_code == 409


def test_invalidated_worker_keeps_project_exclusive_until_exit(setup, monkeypatch):
    client, args, app = setup
    imported(client, args)
    other_args = {**args, 'output_dir': args['output_dir'] + '-other'}
    with TestClient(create_app(root=app.state.store.root, import_ifc=model, import_scan=scan), base_url='http://127.0.0.1:8765') as other:
        imported(other, other_args)
    client.post('/api/alignment/confirm')
    entered, release = threading.Event(), threading.Event()
    from hemyrso import geometry
    original = geometry.compare_native
    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return original(*args, **kwargs)
    monkeypatch.setattr(geometry, 'compare_native', blocked)
    try:
        assert client.post('/api/compare', json={}).status_code == 200
        assert entered.wait(2)
        from pathlib import Path
        Path(args['scan_path']).write_text('replacement scan')
        assert client.get('/api/geometry').status_code == 409
        assert client.post('/api/project', json={**args, 'output_dir': args['output_dir'] + '-new'}).status_code == 409
        assert client.post('/api/project/open', json={'output_dir': other_args['output_dir']}).status_code == 409
        assert client.get('/api/state').json()['job']['status'] == 'running'
    finally:
        release.set()
    failed = wait(client)
    assert failed['job']['status'] == 'failed'
    assert failed['project']['runs'] == []
    assert failed['project']['active_run'] is None
    assert json.loads((Path(other_args['output_dir']) / 'manifest.json').read_text())['runs'] == []
    assert client.post('/api/project', json={**args, 'output_dir': args['output_dir'] + '-new'}).status_code == 200
    selected = wait(client)
    assert selected['job']['status'] == 'ready'
    assert selected['project']['runs'] == []


def test_comparison_rechecks_hash_before_publishing(setup, monkeypatch):
    client, args, app = setup
    imported(client, args)
    client.post('/api/alignment/confirm')
    entered, release = threading.Event(), threading.Event()
    from hemyrso import geometry
    original = geometry.compare_native
    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(5)
        return original(*args, **kwargs)
    monkeypatch.setattr(geometry, 'compare_native', blocked)
    try:
        client.post('/api/compare', json={})
        assert entered.wait(2)
        import os
        from pathlib import Path
        path = Path(args['scan_path'])
        before = path.stat()
        path.write_text('xxxx')
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
    finally:
        release.set()
    state = wait(client)
    assert state['job']['status'] == 'failed'
    assert state['project']['runs'] == []
    assert client.get('/api/geometry').status_code == 409


def test_ifc_source_is_active_validated_and_local(setup):
    from pathlib import Path
    client, args, app = setup
    assert client.get('/api/ifc').status_code == 409
    imported(client, args)
    source = Path(args['ifc_path'])
    response = client.get('/api/ifc?path=not-allowed.ifc')
    assert response.status_code == 200
    assert response.content == source.read_bytes()
    assert response.headers['cache-control'] == 'no-store'
    assert client.get('/api/ifc', headers={'Origin': 'https://evil.test'}).status_code == 403
    assert client.get('/api/ifc', headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
    # A replacement with unchanged size and mtime must still fail its content hash.
    stat = source.stat()
    source.write_bytes(b'other')
    import os
    os.utime(source, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert client.get('/api/ifc').status_code == 409
    assert client.get('/api/geometry').status_code == 409


@pytest.mark.skipif(__import__('os').name != 'nt', reason='Windows sharing violations only')
def test_atomic_replace_retries_transient_windows_sharing_violation(tmp_path, monkeypatch):
    import os
    from hemyrso import projects
    source, target = tmp_path / 'manifest.tmp', tmp_path / 'manifest.json'
    source.write_text('new'); target.write_text('old')
    real, calls = os.replace, []
    def busy(a, b):
        calls.append(a)
        if len(calls) < 3: raise PermissionError(5, 'Access is denied')
        return real(a, b)
    monkeypatch.setattr(projects.os, 'replace', busy)
    projects.replace(source, target)
    assert target.read_text() == 'new' and len(calls) == 3
    calls.clear(); source.write_text('again')
    with pytest.raises(PermissionError):
        projects.replace(source, target, attempts=2)
