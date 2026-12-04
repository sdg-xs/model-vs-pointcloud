import sys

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
    status = c2m.worker_status()
    assert not status['available'] and 'not found' in status['detail']
    with pytest.raises(RuntimeError, match='engine not found'):
        c2m.measure([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], [[.2, .2, .1]])


def test_worker_without_matching_protocol_is_reported_outdated(monkeypatch):
    # The Python interpreter rejects --protocol, standing in for an outdated worker build.
    monkeypatch.setenv('HEMYRSO_C2M_WORKER', sys.executable)
    status = c2m.worker_status()
    assert not status['available'] and 'out of date' in status['detail']
    with pytest.raises(RuntimeError, match='out of date'):
        c2m.measure([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], [[.2, .2, .1]])


@pytest.mark.skipif(not c2m.worker_path().is_file(), reason='native worker not configured')
def test_built_worker_reports_adapter_protocol():
    assert c2m.worker_status() == dict(available=True, detail=None)


def test_automatic_capacity_is_device_limited_and_explicit(monkeypatch, tmp_path):
    from collections import namedtuple
    usage = namedtuple('usage', 'total used free')
    monkeypatch.setattr(c2m, 'available_memory', lambda: 1024 * 1024 * 1024)
    monkeypatch.setattr(c2m.shutil, 'disk_usage', lambda path: usage(10**12, 0, 10**12))
    result = c2m.automatic_capacity(np.zeros((3, 3)), np.zeros((1, 3)), tmp_path)
    assert result['limiting_resource'] == 'C2M protocol'
    assert result['capacity'] == np.iinfo(np.uint32).max
    assert result['batch_capacity'] == c2m.WORKER_BATCH_SIZE
    monkeypatch.setattr(c2m, 'available_memory', lambda: 1)
    with pytest.raises(RuntimeError, match='Insufficient memory for a C2M point batch'):
        c2m.automatic_capacity(np.zeros((3, 3)), np.zeros((1, 3)), tmp_path)


def test_capacity_accounts_for_staging_and_result_array_bytes(monkeypatch, tmp_path):
    from collections import namedtuple
    usage = namedtuple('usage', 'total used free')
    monkeypatch.setattr(c2m, 'available_memory', lambda: 1024 * 1024 * 1024)
    calls = iter((usage(100000, 0, 110 * 200 + 112), usage(100000, 0, 74 * 100)))
    monkeypatch.setattr(c2m.shutil, 'disk_usage', lambda path: next(calls))
    result = c2m.automatic_capacity(np.zeros((3, 3)), np.zeros((1, 3)), tmp_path)
    assert result['capacity'] == 100
    assert result['limiting_resource'] == 'result disk'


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


@pytest.mark.skipif(not c2m.worker_path().is_file(), reason='native worker not configured')
def test_native_worker_reuses_mesh_across_point_batches():
    points = np.column_stack((np.linspace(.1, .7, c2m.WORKER_BATCH_SIZE + 1),
                              np.full(c2m.WORKER_BATCH_SIZE + 1, .2),
                              np.full(c2m.WORKER_BATCH_SIZE + 1, .03)))
    result = c2m.measure([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], points)
    assert len(result['distances_m']) == c2m.WORKER_BATCH_SIZE + 1
    np.testing.assert_allclose(result['distances_m'], .03, atol=.00001)


@pytest.mark.skipif(not c2m.worker_path().is_file(), reason='native worker not configured')
def test_native_worker_accepts_resource_derived_batch_size():
    points = np.column_stack((np.linspace(.1, .7, 37), np.full(37, .2), np.full(37, .03)))
    result = c2m.measure([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]], points, batch_size=7)
    assert result['engine']['batch_size'] == 7
    assert len(result['distances_m']) == len(points)
