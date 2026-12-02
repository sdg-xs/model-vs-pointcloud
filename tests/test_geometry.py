import numpy as np
import pytest
import ifcopenshell
from ifcopenshell.api import run

from hemyrso import geometry as g


def test_alignment_recovers_rigid_transform():
    source = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1.]])
    matrix = np.array([[0, -1, 0, 3], [1, 0, 0, 4], [0, 0, 1, 5], [0, 0, 0, 1.]])
    target = source @ matrix[:3, :3].T + matrix[:3, 3]
    result = g.solve_alignment(source, target)
    np.testing.assert_allclose(result['matrix'], matrix, atol=1e-12)
    np.testing.assert_allclose(g.transform_points(source, result['matrix']), target, atol=1e-12)
    assert result['rms_mm'] < 1e-9


def test_alignment_rejects_collinear_and_nonfinite():
    for points in [[[0, 0, 0], [1, 0, 0], [2, 0, 0]], [[0, 0, 0], [1, 0, 0], [0, np.nan, 0]]]:
        with pytest.raises(ValueError):
            g.solve_alignment(points, points)


def test_exact_surface_distances_and_empty_region():
    vertices = [[0, 0, 0], [10, 0, 0], [0, 10, 0]]
    result = g.compare(vertices, [[0, 1, 2]], [7], [[1, 1, 0], [2, 1, .01], [3, 1, .04]], np.eye(4), voxel_mm=1)
    np.testing.assert_allclose(result['distances_mm'], [0, 10, 40], atol=1e-8)
    assert result['suspect'] == [False, False, True]
    assert result['element_indices'] == [7, 7, 7]
    for points in [[], [[20, 20, 20]]]:
        with pytest.raises(ValueError, match='[Ee]mpty|[Nn]o .*points'):
            g.compare(vertices, [[0, 1, 2]], [7], points, np.eye(4), bounds=[[0, 0, 0], [10, 10, 10]])
    with pytest.raises(ValueError):
        g.compare([], [], [], [[0, 0, 0]], np.eye(4))


def test_sampling_is_repeatable_and_bounded_after_transform():
    points = np.column_stack([np.arange(100) / 100, np.ones(100), np.zeros(100)])
    matrix = np.eye(4)
    matrix[0, 3] = 2
    args = ([[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[0, 1, 2]], [0], points, matrix)
    first = g.compare(*args, voxel_mm=20, max_points=5, bounds=[[2.2, 0, -1], [2.8, 2, 1]])
    assert first['sample_count'] == 5
    assert first['points'] == g.compare(*args, voxel_mm=20, max_points=5, bounds=[[2.2, 0, -1], [2.8, 2, 1]])['points']
    assert all(2.2 <= p[0] <= 2.8 for p in first['points'])


def _splat_ply(path, xyz, extra=('f_dc_0', 'opacity', 'scale_0', 'rot_0'), comments=('nemy_aligned_z_up',)):
    names = ['x', 'y', 'z', *extra]
    header = 'ply\nformat binary_little_endian 1.0\n' + ''.join(f'comment {c}\n' for c in comments) + 'element vertex %d\n' % len(xyz)
    header += ''.join(f'property float {name}\n' for name in names) + 'end_header\n'
    rows = np.zeros((len(xyz), len(names)), dtype='<f4')
    rows[:, :3] = xyz
    path.write_bytes(header.encode('ascii') + rows.tobytes())
    return path


def test_splat_ply_centres_in_file_coordinates_and_invalid_exclusion(tmp_path):
    path = _splat_ply(tmp_path / 'splats.ply', [[1, 2, 3], [4, 5, 6], [np.nan, 0, 0]])
    result = g.load_splat_ply(path, voxel_m=.001)
    np.testing.assert_allclose(result['points'], [[1, 2, 3], [4, 5, 6]])
    assert (result['declared_count'], result['valid_count'], result['excluded_count']) == (3, 2, 1)
    assert result['bounds'] == [[1, 2, 3], [4, 5, 6]]
    assert result['source_format'] == 'gaussian-splat-ply'
    assert result['header_comments'] == ['nemy_aligned_z_up']
    assert result['header_offset'] is None


def test_offset_ply_copy_keeps_vertices_and_reports_offset(tmp_path):
    from hemyrso.ply_offset import payload_sha256, write_offset_ply
    source = _splat_ply(tmp_path / 'local.ply', [[1, 2, 3], [4, 5, 6]], comments=('nemy_aligned_z_up 1', 'offsetx 100'))
    offset = [583751.2176079703, 6638565.723638463, 53.75873123214562]
    write_offset_ply(source, tmp_path / 'placed.ply', offset)
    assert payload_sha256(tmp_path / 'placed.ply') == payload_sha256(source)
    result = g.load_splat_ply(tmp_path / 'placed.ply', voxel_m=.001)
    assert result['header_offset'] == offset
    assert 'nemy_aligned_z_up 1' in result['header_comments'] and 'offsetx 100' not in result['header_comments']
    np.testing.assert_allclose(result['points'], [[1, 2, 3], [4, 5, 6]])
    with pytest.raises(FileExistsError):
        write_offset_ply(source, tmp_path / 'placed.ply', offset)
    partial = g.load_splat_ply(source, voxel_m=.001)
    assert partial['header_offset'] is None and any('offset comments' in w for w in partial['warnings'])


def test_splat_ply_rejects_truncated_or_ascii(tmp_path):
    path = _splat_ply(tmp_path / 'cut.ply', [[1, 2, 3], [4, 5, 6]])
    path.write_bytes(path.read_bytes()[:-4])
    with pytest.raises(ValueError, match='size'):
        g.load_splat_ply(path)
    ascii_ply = tmp_path / 'ascii.ply'
    ascii_ply.write_text('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n')
    with pytest.raises(ValueError, match='binary'):
        g.load_splat_ply(ascii_ply)


def test_automatic_source_sampling_uses_original_without_silent_cap(tmp_path):
    xyz = np.column_stack([np.arange(250_010, dtype=np.float64) / 100, np.zeros(250_010), np.ones(250_010)])
    path = _splat_ply(tmp_path / 'full.ply', xyz, extra=())
    assert g.load_splat_ply(path, voxel_m=.001)['sample_count'] == 250_000
    points, _, stats = g._automatic_scan_points(path, np.eye(4), None, None, 300_000, None)
    assert len(points) == 250_010 and not stats['capacity_limited']
    with pytest.raises(RuntimeError, match='insufficient for all selected points'):
        g._automatic_scan_points(path, np.eye(4), None, None, 1000, None)
    with pytest.raises(RuntimeError, match='insufficient for the voxel sample'):
        g._automatic_scan_points(path, np.eye(4), None, 1, 1000, None)


def test_automatic_source_sampling_applies_transform_and_region(tmp_path):
    path = _splat_ply(tmp_path / 'placed.ply', [[0, 0, 0], [.1, 0, 0], [.2, 0, 0], [np.nan, 0, 0]], extra=())
    matrix = np.eye(4)
    matrix[0, 3] = 100
    points, bounds, stats = g._automatic_scan_points(path, matrix, [[100.05, -1, -1], [100.3, 1, 1]], 1, 10, None)
    np.testing.assert_allclose(points[:, 0], [100.1, 100.2], atol=1e-6)
    assert stats['valid_count'] == 3 and stats['region_count'] == 2 and not stats['capacity_limited']
    assert bounds == [[100.05, -1, -1], [100.3, 1, 1]]


def test_ifc_millimetres_and_world_placement(tmp_path):
    model = ifcopenshell.file(schema='IFC4')
    project = run('root.create_entity', model, ifc_class='IfcProject')
    run('unit.assign_unit', model, units=[run('unit.add_si_unit', model, unit_type='LENGTHUNIT', prefix='MILLI')])
    context = run('context.add_context', model, context_type='Model')
    body = run('context.add_context', model, context_type='Model', context_identifier='Body', target_view='MODEL_VIEW', parent=context)
    wall = run('root.create_entity', model, ifc_class='IfcWall', name='metre wall')
    representation = run('geometry.add_wall_representation', model, context=body, length=2, height=3, thickness=.2)
    run('geometry.assign_representation', model, product=wall, representation=representation)
    matrix = np.eye(4)
    matrix[0, 3] = 5
    run('geometry.edit_object_placement', model, product=wall, matrix=matrix, is_si=True)
    path = tmp_path / 'millimetres.ifc'
    model.write(str(path))
    result = g.load_ifc(str(path))
    np.testing.assert_allclose(result['bounds'], [[5, 0, 0], [7, .2, 3]], atol=1e-6)
    assert result['elements'][0]['guid'] == wall.GlobalId
    assert len(result['triangle_elements']) == len(result['faces'])


def test_ifc_opening_volumes_are_not_model_surfaces(tmp_path):
    model = ifcopenshell.file(schema='IFC4')
    run('root.create_entity', model, ifc_class='IfcProject')
    run('unit.assign_unit', model, units=[run('unit.add_si_unit', model, unit_type='LENGTHUNIT')])
    context = run('context.add_context', model, context_type='Model')
    body = run('context.add_context', model, context_type='Model', context_identifier='Body', target_view='MODEL_VIEW', parent=context)
    products = {}
    for ifc_class in ('IfcWall', 'IfcOpeningElement'):
        product = products[ifc_class] = run('root.create_entity', model, ifc_class=ifc_class)
        representation = run('geometry.add_wall_representation', model, context=body, length=1, height=1, thickness=.2)
        run('geometry.assign_representation', model, product=product, representation=representation)
    path = tmp_path / 'opening.ifc'
    model.write(str(path))
    result = g.load_ifc(str(path))
    assert [e['guid'] for e in result['elements']] == [products['IfcWall'].GlobalId]
    assert not any(products['IfcOpeningElement'].GlobalId in w for w in result['warnings'])
