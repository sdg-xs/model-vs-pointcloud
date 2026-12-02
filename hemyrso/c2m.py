"""Development adapter for the pinned CCCoreLib worker."""
import math
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

import numpy as np


REVISION = '38bd1542efa51db7e1afd93c61102a86210e2f1c'
RECORD = np.dtype([('distance', '<f8'), ('closest', '<f4', (3,)), ('triangle', '<u4')])
MAX_ROUNDING_ERROR_M = 0.00001


def worker_path():
    configured = os.environ.get('HEMYRSO_C2M_WORKER')
    return Path(configured) if configured else Path(__file__).resolve().parent.parent / 'native' / 'cc-distance' / 'build' / 'hemyrso-cc-distance.exe'


def available_memory():
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes

        class MemoryStatus(ctypes.Structure):
            _fields_ = [('length', wintypes.DWORD), ('load', wintypes.DWORD),
                        ('total_phys', ctypes.c_ulonglong), ('avail_phys', ctypes.c_ulonglong),
                        ('total_page', ctypes.c_ulonglong), ('avail_page', ctypes.c_ulonglong),
                        ('total_virtual', ctypes.c_ulonglong), ('avail_virtual', ctypes.c_ulonglong),
                        ('avail_extended', ctypes.c_ulonglong)]

        status = MemoryStatus()
        status.length = ctypes.sizeof(status)
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        if not kernel.GlobalMemoryStatusEx(ctypes.byref(status)):
            raise OSError(ctypes.get_last_error(), 'Could not query available physical memory')
        return int(status.avail_phys)
    if os.name == 'posix':
        try:
            meminfo = Path(os.sep, 'proc', 'meminfo').read_text()
            available = int(next(line.split()[1] for line in meminfo.splitlines()
                                 if line.startswith('MemAvailable:'))) * 1024
            cgroup = Path(os.sep, 'sys', 'fs', 'cgroup')
            limit_path, current_path = cgroup / 'memory.max', cgroup / 'memory.current'
            if limit_path.is_file() and current_path.is_file():
                limit = limit_path.read_text().strip()
                if limit != 'max':
                    available = min(available, max(0, int(limit) - int(current_path.read_text().strip())))
            return available
        except (OSError, ValueError, StopIteration) as error:
            raise RuntimeError('Could not determine available memory for automatic C2M comparison') from error
    raise RuntimeError('Automatic C2M capacity is not supported on this operating system')


def automatic_capacity(vertices, faces, result_directory):
    """Conservative estimate, not a guarantee of available worker/browser capacity."""
    memory = available_memory()
    temp_free = shutil.disk_usage(tempfile.gettempdir()).free
    result_free = shutil.disk_usage(result_directory).free
    # Reserve for mesh copies, voxel sampling, native C2M, Python/JSON results and the browser.
    mesh_reserve = len(vertices) * 32 + len(faces) * 128 + 16 * 1024 * 1024
    limits = {
        'memory': max(0, memory // 4 - mesh_reserve) // 2048,
        'temporary disk': temp_free // 4 // 64,
        'result disk': result_free // 4 // 128,
        'C2M protocol': int(np.iinfo(np.uint32).max),
    }
    limiting_resource = min(limits, key=limits.get)
    capacity = limits[limiting_resource]
    if capacity < 1:
        raise RuntimeError(f'Insufficient {limiting_resource} for automatic C2M comparison')
    return dict(capacity=capacity, limiting_resource=limiting_resource,
                available_memory_bytes=memory, temporary_disk_free_bytes=temp_free,
                result_disk_free_bytes=result_free)


def _write_rebased(stream, coordinates, origin):
    largest_error = 0.
    for start in range(0, len(coordinates), 100000):
        local = coordinates[start:start + 100000] - origin
        encoded = local.astype('<f4')
        if not np.isfinite(encoded).all():
            raise ValueError('C2M local coordinates exceed float32 range')
        largest_error = max(largest_error, float(np.linalg.norm(local - encoded, axis=1).max()))
        encoded.tofile(stream)
    return largest_error


def measure(vertices, faces, points):
    """Measure project-metre points against ordered triangles, retaining closest locations."""
    vertices = np.asarray(vertices, dtype=np.float64)
    points = np.asarray(points, dtype=np.float64)
    raw_faces = np.asarray(faces)
    faces = np.asarray(faces, dtype=np.int64)
    if (vertices.ndim != 2 or vertices.shape[1] != 3 or not len(vertices) or
            points.ndim != 2 or points.shape[1] != 3 or not len(points) or
            not np.isfinite(vertices).all() or not np.isfinite(points).all() or
            faces.ndim != 2 or faces.shape[1] != 3 or not len(faces) or
            not np.array_equal(raw_faces, faces) or faces.min() < 0 or faces.max() >= len(vertices) or
            max(len(vertices), len(faces), len(points)) > np.iinfo(np.uint32).max):
        raise ValueError('Invalid native C2M geometry')
    executable = worker_path()
    if not executable.is_file():
        raise RuntimeError(f'CCCoreLib worker not found: {executable}. Build the native worker before comparing.')
    minimum = np.minimum(vertices.min(axis=0), points.min(axis=0))
    maximum = np.maximum(vertices.max(axis=0), points.max(axis=0))
    origin = minimum + (maximum - minimum) / 2
    level = max(3, min(8, math.ceil(math.log2(max(2, 2 * len(points) ** (1 / 3))))))
    with tempfile.TemporaryDirectory(prefix='hemyrso-c2m-') as directory:
        source = Path(directory) / 'input.bin'
        output = Path(directory) / 'output.bin'
        with source.open('wb') as stream:
            stream.write(struct.pack('<8s4I', b'HM2M0001', len(vertices), len(faces), len(points), level))
            vertex_error = _write_rebased(stream, vertices, origin)
            faces.astype('<u4').tofile(stream)
            point_error = _write_rebased(stream, points, origin)
        if vertex_error + point_error > MAX_ROUNDING_ERROR_M:
            raise ValueError('C2M local coordinate precision exceeds 0.01 mm; reduce the coordinate extent')
        try:
            process = subprocess.run([str(executable), str(source), str(output)], capture_output=True, check=False)
        except OSError as error:
            raise RuntimeError(f'Could not start CCCoreLib worker: {error}') from error
        if process.returncode:
            detail = process.stderr.decode('utf-8', errors='replace').strip()
            raise RuntimeError(f'CCCoreLib worker failed ({process.returncode}): {detail or "no error details"}')
        try:
            if output.stat().st_size != 12 + len(points) * RECORD.itemsize:
                raise ValueError('Invalid worker output length')
            with output.open('rb') as stream:
                header = stream.read(12)
                if len(header) != 12 or struct.unpack('<8sI', header) != (b'HM2R0001', len(points)):
                    raise ValueError('Invalid worker output header')
                records = np.fromfile(stream, dtype=RECORD)
        except OSError as error:
            raise RuntimeError(f'Could not read CCCoreLib worker output: {error}') from error
    if (len(records) != len(points) or not np.isfinite(records['distance']).all() or
            (records['distance'] < 0).any() or not np.isfinite(records['closest']).all() or
            (records['triangle'] >= len(faces)).any()):
        raise ValueError('Invalid worker output records')
    closest = records['closest'].astype(np.float64) + origin
    reconstructed = np.linalg.norm(points - closest, axis=1)
    if (np.abs(reconstructed - records['distance']) > 3 * MAX_ROUNDING_ERROR_M).any():
        raise ValueError('Worker distance and closest-point results disagree')
    return {
        'distances_m': records['distance'].copy(),
        'closest_points': closest,
        'triangle_indices': records['triangle'].astype(np.int64),
        'engine': {
            'name': 'CCCoreLib C2M', 'revision': REVISION, 'octree_level': level,
            'signed': False, 'distance_map': False, 'max_search_distance_m': 0,
            'robust': True, 'multithread': False, 'local_origin': origin.tolist(),
            'coordinate_precision': 'float32', 'input_rounding_bound_m': vertex_error + point_error,
        },
    }
