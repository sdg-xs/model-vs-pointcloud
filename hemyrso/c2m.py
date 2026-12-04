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
WORKER_BATCH_SIZE = 100_000
PROTOCOL = 'HM2M0002'
_worker_status = {}


def worker_path():
    configured = os.environ.get('HEMYRSO_C2M_WORKER')
    return Path(configured) if configured else Path(__file__).resolve().parent.parent / 'native' / 'cc-distance' / 'build' / 'hemyrso-cc-distance.exe'


def worker_status():
    """Reports whether the worker exists and speaks this adapter's protocol; cached per executable version."""
    path = worker_path()
    try:
        stat = path.stat()
    except OSError:
        return dict(available=False, detail=f'Comparison engine not found at {path}. '
                    'Restart the development server (npm run dev) to build it.')
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    if key not in _worker_status:
        try:
            process = subprocess.run([str(path), '--protocol'], capture_output=True, timeout=15, check=False)
            reported = process.stdout.decode('ascii', errors='replace').strip() if process.returncode == 0 else ''
        except (OSError, subprocess.TimeoutExpired):
            reported = ''
        _worker_status.clear()
        _worker_status[key] = (dict(available=True, detail=None) if reported == PROTOCOL else
                               dict(available=False, detail='The comparison engine is out of date. '
                                    'Restart the development server (npm run dev) to rebuild it.'))
    return dict(_worker_status[key])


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
    # Bound native working memory by batch size; total points are constrained by disk instead.
    mesh_reserve = len(vertices) * 32 + len(faces) * 128 + 16 * 1024 * 1024
    batch_capacity = min(WORKER_BATCH_SIZE, max(0, memory // 4 - mesh_reserve) // 2048)
    if batch_capacity < 1:
        raise RuntimeError('Insufficient memory for a C2M point batch')
    model_file_bytes = (len(vertices) + len(faces)) * 12 + 64
    limits = {
        'temporary disk': max(0, temp_free - model_file_bytes) // 110,
        'result disk': result_free // 74,
        'C2M protocol': int(np.iinfo(np.uint32).max),
    }
    limiting_resource = min(limits, key=limits.get)
    capacity = limits[limiting_resource]
    if capacity < 1:
        raise RuntimeError(f'Insufficient {limiting_resource} for automatic C2M comparison')
    return dict(capacity=capacity, limiting_resource=limiting_resource, batch_capacity=batch_capacity,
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


def measure(vertices, faces, points, output_path=None, return_records=False, batch_size=WORKER_BATCH_SIZE):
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
    status = worker_status()
    if not status['available']:
        raise RuntimeError(status['detail'])
    if return_records and output_path is None:
        raise ValueError('A persistent worker output path is required for streamed results')
    if type(batch_size) is not int or not 1 <= batch_size <= WORKER_BATCH_SIZE:
        raise ValueError(f'C2M batch size must be an integer from 1 to {WORKER_BATCH_SIZE}')
    minimum = np.minimum(vertices.min(axis=0), points.min(axis=0))
    maximum = np.maximum(vertices.max(axis=0), points.max(axis=0))
    origin = minimum + (maximum - minimum) / 2
    level = max(3, min(8, math.ceil(math.log2(max(2, 2 * len(points) ** (1 / 3))))))
    with tempfile.TemporaryDirectory(prefix='hemyrso-c2m-') as directory:
        source = Path(directory) / 'input.bin'
        output = Path(output_path) if output_path is not None else Path(directory) / 'output.bin'
        with source.open('wb') as stream:
            stream.write(struct.pack('<8s5I', PROTOCOL.encode('ascii'), len(vertices), len(faces), len(points), level,
                                     batch_size))
            vertex_error = _write_rebased(stream, vertices, origin)
            faces.astype('<u4').tofile(stream)
            point_error = 0.
            for start in range(0, len(points), batch_size):
                batch = points[start:start + batch_size]
                stream.write(struct.pack('<I', len(batch)))
                point_error = max(point_error, _write_rebased(stream, batch, origin))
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
                if return_records:
                    records = np.memmap(output, mode='r', dtype=RECORD, offset=12, shape=(len(points),))
                else:
                    records = np.fromfile(stream, dtype=RECORD)
        except OSError as error:
            raise RuntimeError(f'Could not read CCCoreLib worker output: {error}') from error
    for start in range(0, len(records), batch_size):
        batch = records[start:start + batch_size]
        if (not np.isfinite(batch['distance']).all() or (batch['distance'] < 0).any() or
                not np.isfinite(batch['closest']).all() or (batch['triangle'] >= len(faces)).any()):
            raise ValueError('Invalid worker output records')
        closest_batch = batch['closest'].astype(np.float64) + origin
        reconstructed = np.linalg.norm(points[start:start + len(batch)] - closest_batch, axis=1)
        if (np.abs(reconstructed - batch['distance']) > 3 * MAX_ROUNDING_ERROR_M).any():
            raise ValueError('Worker distance and closest-point results disagree')
    engine = {
        'name': 'CCCoreLib C2M', 'revision': REVISION, 'octree_level': level,
        'batch_size': batch_size,
        'signed': False, 'distance_map': False, 'max_search_distance_m': 0,
        'robust': True, 'multithread': False, 'local_origin': origin.tolist(),
        'coordinate_precision': 'float32', 'input_rounding_bound_m': vertex_error + point_error,
    }
    if return_records:
        return dict(records=records, origin=origin, engine=engine)
    distances = records['distance'].copy()
    closest = records['closest'].astype(np.float64) + origin
    triangles = records['triangle'].astype(np.int64)
    return {
        'distances_m': distances,
        'closest_points': closest,
        'triangle_indices': triangles,
        'engine': engine,
    }
