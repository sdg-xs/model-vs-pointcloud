import numpy as np
import pytest
import pye57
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


def test_e57_station_pose_once_and_invalid_exclusion(tmp_path):
    path = str(tmp_path / 'posed.e57')
    with pye57.E57(path, mode='w') as writer:
        writer.write_scan_raw(dict(cartesianX=np.array([1., 2., 3.]), cartesianY=np.array([0., 0., 0.]), cartesianZ=np.array([0., 0., 0.]), cartesianInvalidState=np.array([0, 0, 1], dtype=np.int8)), rotation=np.array([2**-.5, 0, 0, 2**-.5]), translation=np.array([10., 20., 30.]))
    result = g.load_e57(path, voxel_m=.001)
    np.testing.assert_allclose(result['points'], [[10, 21, 30], [10, 22, 30]], atol=1e-6)
    assert result['declared_count'] == 3
    assert result['valid_count'] == 2
    assert result['excluded_count'] == 1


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
