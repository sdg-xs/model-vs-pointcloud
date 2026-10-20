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


def upload_model(client, project_id, manifest=None, files=None):
    if manifest is None: manifest,files=prepared(project_id)
    return client.post('/api/model-assets',data=dict(projectId=project_id,manifest=json.dumps(manifest),expected=json.dumps(expected(client))),
        files={k:(k,v,'application/octet-stream') for k,v in files.items()})


def test_converter_scalar_xyz_buffer_count(tmp_path):
    """Match the real TypeScript producer: nine float64 scalars = three vertices."""
    with TestClient(create_app(root=tmp_path), base_url='http://127.0.0.1:8765') as client:
        project_id = client.post('/api/workspaces', json={'name': 'Scalar XYZ'}).json()['projectId']
        manifest, files = prepared(project_id)
        manifest['mesh']['positions']['count'] = 9
        response = upload_model(client, project_id, manifest, files)
        assert response.status_code == 200, response.text


@pytest.mark.parametrize('scan_first',[True,False])
def test_upload_roundtrip_and_comparison(tmp_path, scan_first):
    def planes(path, progress=None):
        data=scan(path,progress)
        data.update(points=np.array([[.1,.1,0],[.2,.2,.01],[.3,.3,.04]]),sample_count=3,valid_count=3,declared_count=3)
        return data
    with TestClient(create_app(root=tmp_path,import_e57=planes),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Planes'}).json()['projectId']
        def upload_scan():
            response=client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'SCAN')})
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
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==200
        assert client.get('/api/state').json()['project']['model_assets']==assets


@pytest.mark.parametrize('failure',['nan','index','hash','length','guid','missing-guid','layout'])
def test_invalid_model_never_published(tmp_path,failure):
    with TestClient(create_app(root=tmp_path),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Invalid'}).json()['projectId']
        manifest,files=prepared(project_id)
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
    app=create_app(root=tmp_path,import_e57=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'One'}).json()['projectId']
        old=expected(client)
        app.state.store.model_limit=2
        response=upload_model(client,project_id)
        assert response.status_code==413
        assert client.get('/api/state').json()['project']['model_assets'] is None
        app.state.store.model_limit=256*1024*1024
        assets=upload_model(client,project_id).json()
        assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(old)),files={'file':('x.e57',b'SCAN')}).status_code==409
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
    with TestClient(create_app(root=tmp_path,import_e57=retry),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Retry'}).json()['projectId']
        assets=upload_model(client,project_id).json()
        for status in ['failed','ready']:
            assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'SCAN')}).status_code==200
            assert wait(client)['job']['status']==status
            assert client.get('/api/state').json()['project']['model_assets']==assets
        assert client.get('/api/state').json()['project']['status']=='ready'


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
        app.state.store.scan_limit=3
        assert client.post('/api/scan-assets',content=b'x',headers={'Content-Length':'10000000','Content-Type':'multipart/form-data; boundary=x'}).status_code==413
        assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected='[]'),files={'file':('x.e57',b'1')}).status_code==400


def test_run_history_provenance_and_finding_export(tmp_path):
    app=create_app(root=tmp_path,import_e57=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'History'}).json()['projectId']
        upload_model(client,project_id)
        client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'SCAN')})
        wait(client)
        client.post('/api/alignment/confirm',json={'expected':expected(client)})
        client.post('/api/compare',json={'expected':expected(client)})
        wait(client)
        result=client.get('/api/results').json()
        assert result['converter']['converter']=='That Open'
        assert result['artifactHashes']['decodedScan']==result['scanGeometry']['sha256']
        assert result['scanGeometry']['arrays']['points']['shape']==[2,3]
        assert result['scanGeometry']['converter']['name']=='hemyrso E57 decoder'
        assert result['artifactHashes']['mesh']==prepared(project_id)[0]['artifacts']['mesh']['sha256']
        finding=client.post('/api/findings',json=dict(sample_index=0,state='confirmed',notes='check',run_id=result['id'],expected=expected(client)))
        assert finding.status_code==200,finding.text
        assert finding.json()['modelVersionId']=='model-v1'
        export=client.get('/api/export.csv')
        assert export.status_code==200,export.text
        assert 'model-v1' in export.text
        old=expected(client)
        assert client.request('DELETE','/api/alignment',json={'expected':old}).status_code==200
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
        response=client.post('/api/scan-assets',content=iter([b'--X\r\nContent-Disposition: form-data; name="file"; filename="x.e57"\r\n\r\n',b'x'*(1024*1024+2),b'\r\n--X--\r\n']),headers={'Content-Type':'multipart/form-data; boundary=X'})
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
    app=create_app(root=tmp_path,import_e57=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Changed mesh'}).json()['projectId']
        assets=upload_model(client,project_id).json()
        client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'SCAN')})
        wait(client)
        client.post('/api/alignment/confirm',json={'expected':expected(client)})
        original=geometry.compare
        def changed(*args,**kwargs):
            path=app.state.store.directory/'assets'/assets['artifacts']['mesh']['artifactId']
            path.write_bytes(b'X'*path.stat().st_size)
            return original(*args,**kwargs)
        monkeypatch.setattr(geometry,'compare',changed)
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
    assert client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'SCAN')}).status_code==200
    assert wait(client)['job']['status']=='ready'
    assert client.post('/api/alignment/confirm',json={'expected':expected(client)}).status_code==200
    return project_id


def run_comparison(client,tolerance=20):
    assert client.post('/api/compare',json={'expected':expected(client),'tolerance_mm':tolerance}).status_code==200
    assert wait(client)['job']['status']=='ready'
    return client.get('/api/results').json()


def test_findings_require_reviewed_active_run_and_allow_historical_patch(tmp_path):
    with TestClient(create_app(root=tmp_path,import_e57=scan),base_url='http://127.0.0.1:8765') as client:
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
        assert client.request('DELETE','/api/alignment',json={'expected':expected(client)}).status_code==200
        patched=client.patch('/api/findings/'+saved['id'],json=dict(state='dismissed',notes='history',expected=expected(client)))
        assert patched.status_code==200
        assert patched.json()['run_id']==first['id']


@pytest.mark.parametrize('phase',['reopen','compare'])
def test_decoded_scan_tamper_rejected(tmp_path,phase):
    app=create_app(root=tmp_path,import_e57=scan)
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


def test_run_npz_tamper_rejected(tmp_path):
    app=create_app(root=tmp_path,import_e57=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=ready_workspace(client)
        result=run_comparison(client)
        store=app.state.store
        store.artifact(store.project['runs'][0]['artifact']).write_bytes(b'changed')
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
    with TestClient(create_app(root=tmp_path,import_e57=decoder),base_url='http://127.0.0.1:8765') as client:
        project_id=client.post('/api/workspaces',json={'name':'Invalid decoded'}).json()['projectId']
        upload_model(client,project_id)
        client.post('/api/scan-assets',data=dict(projectId=project_id,expected=json.dumps(expected(client))),files={'file':('x.e57',b'SCAN')})
        state=wait(client)
        assert state['job']['status']=='failed'
        assert state['project']['status']=='awaiting-assets'
        assert state['project']['scan_summary'] is None


def test_restored_scan_metadata_count_checked(tmp_path):
    app=create_app(root=tmp_path,import_e57=scan)
    with TestClient(app,base_url='http://127.0.0.1:8765') as client:
        project_id=ready_workspace(client)
        store=app.state.store
        store.project['scan_summary']['sample_count']+=1
        store.save()
        assert client.post('/api/workspaces/'+project_id+'/open').status_code==409
