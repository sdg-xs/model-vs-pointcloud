import numpy as np
import pytest

from hemyrso import c2m
from hemyrso import geometry


@pytest.mark.skipif(not c2m.worker_path().is_file(), reason='native worker not configured')
@pytest.mark.parametrize('offset', [np.zeros(3), np.array([583751., 6638565., 53.])])
def test_native_c2m_reference_and_project_offset(offset):
    vertices = np.array([[0, 0, 0], [2, 0, 0], [0, 2, 0]], dtype=float) + offset
    points = np.array([[.25, .25, -.04], [.5, .25, 0], [.25, .5, .01],
                       [.25, .25, .02], [1, -.03, .04]]) + offset
    result = c2m.measure(vertices, [[0, 1, 2]], points)
    np.testing.assert_allclose(result['distances_m'] * 1000, [40, 0, 10, 20, 50], atol=.01)
    np.testing.assert_allclose(result['closest_points'] - offset,
                               [[.25, .25, 0], [.5, .25, 0], [.25, .5, 0],
                                [.25, .25, 0], [1, 0, 0]], atol=.00001)
    np.testing.assert_array_equal(result['triangle_indices'], [0, 0, 0, 0, 0])
    assert 0 < result['engine']['octree_level'] <= 8


def test_missing_worker_is_explicit(monkeypatch, tmp_path):
    monkeypatch.setenv('HEMYRSO_C2M_WORKER', str(tmp_path / 'missing'))
    with pytest.raises(RuntimeError, match='worker not found'):
        c2m.measure([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], [[.2, .2, .1]])


def test_automatic_capacity_is_device_limited_and_explicit(monkeypatch, tmp_path):
    from collections import namedtuple
    usage = namedtuple('usage', 'total used free')
    monkeypatch.setattr(c2m, 'available_memory', lambda: 1024 * 1024 * 1024)
    monkeypatch.setattr(c2m.shutil, 'disk_usage', lambda path: usage(10**12, 0, 10**12))
    result = c2m.automatic_capacity(np.zeros((3, 3)), np.zeros((1, 3)), tmp_path)
    assert result['limiting_resource'] == 'memory'
    assert result['capacity'] == (1024 * 1024 * 1024 // 4 - 3 * 32 - 128 - 16 * 1024 * 1024) // 2048
    monkeypatch.setattr(c2m, 'available_memory', lambda: 1)
    with pytest.raises(RuntimeError, match='Insufficient memory'):
        c2m.automatic_capacity(np.zeros((3, 3)), np.zeros((1, 3)), tmp_path)


@pytest.mark.skipif(not c2m.worker_path().is_file(), reason='native worker not configured')
def test_native_triangle_identity_and_tolerance():
    vertices = [[0, 0, 0], [2, 0, 0], [0, 2, 0], [4, 0, 0], [6, 0, 0], [4, 2, 0]]
    faces = [[0, 1, 2], [3, 4, 5]]
    points = [[.25, .25, .02], [4.25, .25, .04], [1, -.03, .04]]
    result = geometry.compare_native(vertices, faces, [7, 9], points, np.eye(4), voxel_mm=1)
    np.testing.assert_allclose(result['distances_mm'], [20, 40, 50], atol=.01)
    assert result['suspect'] == [False, True, True]
    assert result['triangle_indices'] == [0, 1, 0]
    assert result['element_indices'] == [7, 9, -1]
    assert result['attribution_ambiguous'] == [False, False, True]


@pytest.mark.skipif(not c2m.worker_path().is_file(), reason='native worker not configured')
def test_native_matches_exact_triangle_oracle_for_ordered_samples():
    vertices = np.array([[0, 0, 0], [2, 0, 0], [0, 2, 0],
                         [1, 1, 1], [3, 1, 1], [1, 3, 1]], dtype=float)
    faces = np.array([[0, 1, 2], [3, 4, 5]])
    points = np.random.default_rng(42).uniform([-.4, -.4, -.5], [3.4, 3.4, 1.5], (80, 3))
    expected = geometry.compare(vertices, faces, [0, 1], points, np.eye(4), voxel_mm=.001)
    actual = geometry.compare_native(vertices, faces, [0, 1], points, np.eye(4), voxel_mm=.001)
    np.testing.assert_allclose(actual['points'], expected['points'])
    np.testing.assert_allclose(actual['distances_mm'], expected['distances_mm'], atol=.01)
