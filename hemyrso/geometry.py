"""Metre-based import, rigid alignment, and unsigned triangle-surface measurement."""
import os
import tempfile
import time

import numpy as np


def _stage(progress, message):
    if progress:
        progress(message)


def _points(value, name='points'):
    points = np.asarray(value, dtype=np.float64)
    if points.size == 0:
        return np.empty((0, 3), dtype=np.float64)
    if points.ndim != 2 or points.shape[1] != 3 or not np.isfinite(points).all():
        raise ValueError(f'{name} must be finite Nx3 coordinates')
    return points


def _matrix(value):
    matrix = np.asarray(value, dtype=np.float64)
    if matrix.shape != (4, 4) or not np.isfinite(matrix).all():
        raise ValueError('Transform must be a finite rigid 4x4 matrix')
    rotation = matrix[:3, :3]
    if not (np.allclose(matrix[3], [0, 0, 0, 1], atol=1e-8) and
            np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-8) and
            np.isclose(np.linalg.det(rotation), 1, atol=1e-8)):
        raise ValueError('Transform must contain a proper rigid rotation, without scale or reflection')
    return matrix


def transform_points(points, matrix):
    points, matrix = _points(points), _matrix(matrix)
    return points @ matrix[:3, :3].T + matrix[:3, 3]


def solve_alignment(source_points, target_points):
    source, target = _points(source_points), _points(target_points)
    if source.shape != target.shape or len(source) < 3:
        raise ValueError('Select at least three corresponding point pairs')
    a, b = source - source.mean(axis=0), target - target.mean(axis=0)
    if np.linalg.matrix_rank(a) < 2 or np.linalg.matrix_rank(b) < 2:
        raise ValueError('Select non-collinear corresponding points in both inputs')
    u, _, vt = np.linalg.svd(a.T @ b)
    correction = np.eye(3)
    correction[2, 2] = np.linalg.det(vt.T @ u.T)
    rotation = vt.T @ correction @ u.T
    matrix = np.eye(4)
    matrix[:3, :3] = rotation
    matrix[:3, 3] = target.mean(axis=0) - rotation @ source.mean(axis=0)
    residuals = np.linalg.norm(transform_points(source, matrix) - target, axis=1) * 1000
    return dict(matrix=matrix.tolist(), residuals_mm=residuals.tolist(), rms_mm=float(np.sqrt(np.mean(residuals ** 2))))


def _settings(voxel, maximum):
    if not np.isfinite(voxel) or voxel <= 0:
        raise ValueError('Voxel resolution must be positive and finite')
    if isinstance(maximum, bool) or not isinstance(maximum, (int, np.integer)) or not 1 <= maximum <= 1000000:
        raise ValueError('Maximum sample count must be an integer between 1 and 1000000')


def _voxel_indices(points, voxel):
    if not len(points):
        return np.empty(0, dtype=np.int64)
    _, indices = np.unique(np.floor(points / voxel), axis=0, return_index=True)
    return np.sort(indices)


def _voxel_sample(points, voxel):
    return points[_voxel_indices(points, voxel)]


def _sample(points, voxel, maximum):
    # First point per origin-anchored voxel; stable source order, evenly spaced cap.
    points = _voxel_sample(points, voxel)
    if len(points) > maximum:
        points = points[np.linspace(0, len(points) - 1, maximum, dtype=np.int64)]
    return points


NON_PHYSICAL_CLASSES = frozenset({
    'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVOIDINGFEATURE', 'IFCSPACE',
    'IFCVIRTUALELEMENT', 'IFCANNOTATION', 'IFCGRID',
})


def load_ifc(path, progress=None):
    import ifcopenshell
    import ifcopenshell.geom

    _stage(progress, 'Opening IFC and converting world geometry to metres')
    model = ifcopenshell.open(str(path))
    settings = ifcopenshell.geom.settings()
    settings.set('use-world-coords', True)
    settings.set('convert-back-units', False)
    vertices, faces, mapping, elements, warnings = [], [], [], [], []
    offset = 0
    for product in model.by_type('IfcProduct'):
        if product.is_a().upper() in NON_PHYSICAL_CLASSES:
            continue
        if not product.Representation:
            warnings.append(f'No representation: {product.is_a()} {product.GlobalId}')
            continue
        _stage(progress, f'Converting {product.is_a()} {product.GlobalId}')
        try:
            shape = ifcopenshell.geom.create_shape(settings, product)
            v = np.asarray(shape.geometry.verts, dtype=np.float64).reshape(-1, 3)
            f = np.asarray(shape.geometry.faces, dtype=np.int64).reshape(-1, 3)
            if not len(f) or not np.isfinite(v).all():
                raise ValueError('No finite triangle surfaces')
        except Exception as error:
            warnings.append(f'Unsupported geometry: {product.is_a()} {product.GlobalId}: {error}')
            continue
        mapping.extend([len(elements)] * len(f))
        elements.append(dict(guid=product.GlobalId, type=product.is_a(), name=product.Name or ''))
        vertices.append(v)
        faces.append(f + offset)
        offset += len(v)
    if not faces:
        raise ValueError('No usable IFC triangle geometry')
    vertices, faces = np.concatenate(vertices), np.concatenate(faces)
    return dict(vertices=vertices, faces=faces, triangle_elements=np.asarray(mapping, dtype=np.int64), elements=elements,
                bounds=[vertices.min(axis=0).tolist(), vertices.max(axis=0).tolist()], warnings=warnings)


_PLY_TYPES = {'char': 'i1', 'int8': 'i1', 'uchar': 'u1', 'uint8': 'u1', 'short': '<i2', 'int16': '<i2',
              'ushort': '<u2', 'uint16': '<u2', 'int': '<i4', 'int32': '<i4', 'uint': '<u4', 'uint32': '<u4',
              'float': '<f4', 'float32': '<f4', 'double': '<f8', 'float64': '<f8'}


OFFSET_COMMENTS = ('offsetx', 'offsety', 'offsetz')


def header_offset(comments, warnings=None):
    """Scanner-style `comment offsetx|offsety|offsetz <metres>`: project coordinates = vertex + offset."""
    values = {}
    for comment in comments:
        parts = comment.split()
        if not parts or parts[0].lower() not in OFFSET_COMMENTS:
            continue
        try:
            value = float(parts[1]) if len(parts) == 2 and parts[0].lower() not in values else np.nan
        except ValueError:
            value = np.nan
        values[parts[0].lower()] = value
    if not values:
        return None
    if set(values) != set(OFFSET_COMMENTS) or not np.isfinite(list(values.values())).all():
        if warnings is not None:
            warnings.append('PLY offset comments are incomplete or invalid; no placement was proposed.')
        return None
    return [values[axis] for axis in OFFSET_COMMENTS]


def _ply_header(path):
    with open(path, 'rb') as stream:
        if stream.readline().strip() != b'ply':
            raise ValueError('Not a PLY file')
        lines = []
        while True:
            line = stream.readline()
            if not line or len(lines) > 10000:
                raise ValueError('Unterminated PLY header')
            text = line.decode('ascii', errors='strict').strip()
            if text == 'end_header':
                return lines, stream.tell()
            lines.append(text)


def _ply_layout(path):
    lines, offset = _ply_header(path)
    if 'format binary_little_endian 1.0' not in lines:
        raise ValueError('Only binary little-endian PLY splats are supported')
    elements = [line.split() for line in lines if line.startswith('element ')]
    if len(elements) != 1 or elements[0][1] != 'vertex':
        raise ValueError('PLY must contain exactly one vertex element')
    declared = int(elements[0][2])
    fields = []
    for line in lines:
        parts = line.split()
        if parts[0] == 'property':
            if parts[1] == 'list' or parts[1] not in _PLY_TYPES:
                raise ValueError(f'Unsupported PLY property: {line}')
            fields.append((parts[2], _PLY_TYPES[parts[1]]))
    names = [name for name, _ in fields]
    if not {'x', 'y', 'z'} <= set(names):
        raise ValueError('PLY vertices require x, y and z')
    gaussian = {'f_dc_0', 'opacity', 'scale_0', 'rot_0'} <= set(names)
    dtype = np.dtype(fields)
    if os.path.getsize(path) != offset + declared * dtype.itemsize:
        raise ValueError('PLY payload size does not match its header')
    if not declared:
        raise ValueError('PLY contains no vertices')
    return lines, offset, declared, dtype, gaussian


def load_splat_ply(path, progress=None, voxel_m=.02, max_points=250000):
    """Gaussian centres from a binary PLY, used as the measured scan sample in file coordinates."""
    _settings(voxel_m, max_points)
    _stage(progress, 'Reading Gaussian splat PLY header')
    lines, offset, declared, dtype, gaussian = _ply_layout(path)
    vertices = np.memmap(path, dtype=dtype, mode='r', offset=offset, shape=(declared,))
    retained = np.empty((0, 3), dtype=np.float64)
    lower, upper = np.full(3, np.inf), np.full(3, -np.inf)
    valid_count = 0
    chunk = 1000000
    for start in range(0, declared, chunk):
        _stage(progress, f'Decoding Gaussian centres {start:,}-{min(start + chunk, declared):,} of {declared:,}')
        block = vertices[start:start + chunk]
        points = np.column_stack([block[axis].astype(np.float64) for axis in 'xyz'])
        points = points[np.isfinite(points).all(axis=1)]
        valid_count += len(points)
        if len(points):
            lower = np.minimum(lower, points.min(axis=0))
            upper = np.maximum(upper, points.max(axis=0))
            retained = _sample(np.concatenate([retained, points]), voxel_m, max_points)
    del block, vertices
    if not valid_count:
        raise ValueError('No valid finite PLY vertices')
    warnings = ['Measured sample uses Gaussian splat centres in PLY file coordinates; splat extent, colour and opacity are not measured.',
                'Bounded analysis sample: first centre per origin-anchored voxel, source order; evenly spaced cap after each 1000000-vertex chunk.']
    if not gaussian:
        warnings.append('PLY lacks Gaussian splat attributes; vertices were treated as plain points.')
    comments = [line[8:] for line in lines if line.startswith('comment ')]
    return dict(points=retained, bounds=[lower.tolist(), upper.tolist()],
                stations=[dict(index=0, declared=declared, valid=valid_count)],
                declared_count=declared, valid_count=valid_count, excluded_count=declared - valid_count,
                sample_count=len(retained), voxel_m=voxel_m, max_points=max_points, warnings=warnings,
                source_format='gaussian-splat-ply' if gaussian else 'point-ply',
                header_comments=comments, header_offset=header_offset(comments, warnings))


def _comparison_mesh(vertices, faces, triangle_elements):
    vertices = _points(vertices, 'vertices')
    raw_faces = np.asarray(faces)
    faces = np.asarray(faces, dtype=np.int64)
    mapping = np.asarray(triangle_elements, dtype=np.int64)
    if (not len(vertices) or faces.ndim != 2 or faces.shape[1] != 3 or not len(faces) or
            not np.array_equal(raw_faces, faces) or faces.min() < 0 or faces.max() >= len(vertices) or
            mapping.shape != (len(faces),) or (mapping < 0).any()):
        raise ValueError('Empty or invalid triangle geometry and element mapping')
    return vertices, faces, mapping


def _comparison_inputs(vertices, faces, triangle_elements, points, matrix, bounds, tolerance_mm, voxel_mm, max_points):
    _settings(voxel_mm, max_points)
    if not np.isfinite(tolerance_mm) or tolerance_mm <= 0:
        raise ValueError('Tolerance must be positive and finite')
    vertices, faces, mapping = _comparison_mesh(vertices, faces, triangle_elements)
    points = transform_points(points, matrix)
    if bounds is not None:
        bounds_array = np.asarray(bounds, dtype=np.float64)
        if bounds_array.shape != (2, 3) or not np.isfinite(bounds_array).all() or (bounds_array[0] > bounds_array[1]).any():
            raise ValueError('Bounds must be finite minimum and maximum metre coordinates')
        points = points[((points >= bounds_array[0]) & (points <= bounds_array[1])).all(axis=1)]
        bounds = bounds_array.tolist()
    if not len(points):
        raise ValueError('No scan points in the selected region')
    points = _sample(points, voxel_mm / 1000, max_points)
    return vertices, faces, mapping, points, bounds


def _automatic_scan_points(path, matrix, bounds, voxel_mm, capacity, progress,
                           limiting_resource='device resources', storage_path=None):
    _, offset, declared, dtype, _ = _ply_layout(path)
    matrix = _matrix(matrix)
    if bounds is not None:
        bounds_array = np.asarray(bounds, dtype=np.float64)
        if bounds_array.shape != (2, 3) or not np.isfinite(bounds_array).all() or (bounds_array[0] > bounds_array[1]).any():
            raise ValueError('Bounds must be finite minimum and maximum metre coordinates')
        bounds = bounds_array.tolist()
    vertices = np.memmap(path, dtype=dtype, mode='r', offset=offset, shape=(declared,))
    full_storage = storage_path is not None and voxel_mm is None
    retained = (np.memmap(storage_path, dtype='<f8', mode='w+', shape=(declared, 3))
                if full_storage else np.empty((0, 3), dtype=np.float64))
    chunks = []
    valid_count = eligible_count = 0
    chunk = min(1000000, max(10000, capacity))
    for start in range(0, declared, chunk):
        _stage(progress, f'Selecting source scan points {start:,}-{min(start + chunk, declared):,} of {declared:,}')
        block = vertices[start:start + chunk]
        points = np.column_stack([block[axis].astype(np.float64) for axis in 'xyz'])
        finite = np.isfinite(points).all(axis=1)
        points = points[finite]
        valid_count += len(points)
        points = points @ matrix[:3, :3].T + matrix[:3, 3]
        if bounds is not None:
            inside = ((points >= bounds_array[0]) & (points <= bounds_array[1])).all(axis=1)
            points = points[inside]
        eligible_count += len(points)
        if len(points):
            if voxel_mm is None:
                if eligible_count > capacity:
                    if full_storage:
                        retained.flush()
                        retained._mmap.close()
                    raise RuntimeError(f'Estimated {limiting_resource} is insufficient for all selected points; '
                                       'use a smaller scan or free system resources')
                if full_storage:
                    retained[eligible_count - len(points):eligible_count] = points
                else:
                    chunks.append(points)
            else:
                retained = _voxel_sample(np.concatenate([retained, points]), voxel_mm / 1000)
                if len(retained) > capacity:
                    raise RuntimeError(f'Estimated {limiting_resource} is insufficient for the voxel sample; '
                                       'narrow the region or increase the voxel size')
    del block, vertices
    if full_storage:
        retained.flush()
        retained = retained[:eligible_count]
    elif voxel_mm is None and chunks:
        retained = np.concatenate(chunks)
    if not len(retained):
        raise ValueError('No scan points in the selected region')
    return retained, bounds, dict(declared_count=declared, valid_count=valid_count,
                                  region_count=eligible_count, capacity_limited=False)


def compare(vertices, faces, triangle_elements, points, matrix, bounds=None, tolerance_mm=20., voxel_mm=20., max_points=100000, progress=None):
    import trimesh

    started = time.perf_counter()
    vertices, faces, mapping, points, bounds = _comparison_inputs(
        vertices, faces, triangle_elements, points, matrix, bounds, tolerance_mm, voxel_mm, max_points)
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    _stage(progress, 'Building triangle spatial index')
    mesh.triangles_tree
    distances, identifiers = [], []
    # Small batches bound candidate allocation; the spatial index searches exact surfaces.
    for start in range(0, len(points), 64):
        _stage(progress, f'Measuring triangle distances {start}/{len(points)}')
        _, distance, triangle_id = trimesh.proximity.closest_point(mesh, points[start:start + 64])
        distances.extend((distance * 1000).tolist())
        identifiers.extend(mapping[triangle_id].tolist())
    return dict(points=points.tolist(), distances_mm=distances, element_indices=identifiers,
                suspect=(np.asarray(distances) > tolerance_mm).tolist(), sample_count=len(points),
                tolerance_mm=tolerance_mm, voxel_mm=voxel_mm, max_points=max_points, bounds=bounds,
                warnings=['Unsigned sampled point-to-surface distances are suspected deviations; unobserved surfaces remain unassessed.'],
                duration_s=time.perf_counter() - started)


def compare_native(vertices, faces, triangle_elements, points, matrix, bounds=None, tolerance_mm=20., voxel_mm=20., max_points=100000, progress=None, source_path=None, result_directory=None):
    from . import c2m

    started = time.perf_counter()
    sampling = None
    if source_path is None:
        vertices, faces, mapping, points, bounds = _comparison_inputs(
            vertices, faces, triangle_elements, points, matrix, bounds, tolerance_mm, voxel_mm, max_points)
    else:
        if voxel_mm is not None:
            _settings(voxel_mm, 1)
        if not np.isfinite(tolerance_mm) or tolerance_mm <= 0:
            raise ValueError('Tolerance must be positive and finite')
        engine = c2m.worker_status()
        if not engine['available']:
            raise RuntimeError(engine['detail'])
        vertices, faces, mapping = _comparison_mesh(vertices, faces, triangle_elements)
        capacity = c2m.automatic_capacity(vertices, faces, result_directory)
        staging = tempfile.TemporaryDirectory(prefix='bimvscloud-c2m-')
        points = records = None
        outputs = {}
        try:
            stage = staging.name
            points, bounds, sampling = _automatic_scan_points(
                source_path, matrix, bounds, voxel_mm, capacity['capacity'], progress,
                capacity['limiting_resource'], os.path.join(stage, 'selected-points.bin') if voxel_mm is None else None)
            sampling.update(mode='full' if voxel_mm is None else 'voxel', source='original-ply', **capacity)
            _stage(progress, 'Measuring exact cloud-to-mesh distances with CCCoreLib')
            measured = c2m.measure(vertices, faces, points,
                                   output_path=os.path.join(stage, 'worker-results.bin'),
                                   return_records=True, batch_size=capacity['batch_capacity'])
            records, origin = measured['records'], measured['origin']
            batch_size = measured['engine']['batch_size']
            count = len(points)
            output_arrays = {
                'distances_mm': ('<f8', (count,)),
                'element_indices': ('<i8', (count,)),
                'suspect': ('?', (count,)),
                'closest_points': ('<f8', (count, 3)),
                'triangle_indices': ('<i8', (count,)),
                'attribution_ambiguous': ('?', (count,)),
            }
            outputs = {
                key: np.lib.format.open_memmap(os.path.join(stage, key + '.npy'), mode='w+',
                                               dtype=dtype, shape=shape)
                for key, (dtype, shape) in output_arrays.items()
            }
            for start in range(0, count, batch_size):
                end = min(start + batch_size, count)
                batch = records[start:end]
                triangles = batch['triangle'].astype(np.int64)
                closest = batch['closest'].astype(np.float64) + origin
                selected = vertices[faces[triangles]]
                area = np.linalg.norm(np.cross(selected[:, 1] - selected[:, 0],
                                               selected[:, 2] - selected[:, 0]), axis=1)
                if (area == 0).any():
                    raise ValueError('Native C2M selected a degenerate triangle')
                ambiguous = np.zeros(end - start, dtype=bool)
                for edge in range(3):
                    edge_start = selected[:, edge]
                    vector = selected[:, (edge + 1) % 3] - edge_start
                    length2 = np.einsum('ij,ij->i', vector, vector)
                    if (length2 == 0).any():
                        raise ValueError('Native C2M selected a degenerate triangle')
                    fraction = np.clip(np.einsum('ij,ij->i', closest - edge_start, vector) / length2, 0, 1)
                    edge_distance = np.linalg.norm(closest - (edge_start + vector * fraction[:, None]), axis=1)
                    ambiguous |= edge_distance <= c2m.MAX_ROUNDING_ERROR_M
                distances = batch['distance'] * 1000
                identifiers = mapping[triangles].copy()
                identifiers[ambiguous] = -1
                outputs['distances_mm'][start:end] = distances
                outputs['element_indices'][start:end] = identifiers
                outputs['suspect'][start:end] = distances > tolerance_mm
                outputs['closest_points'][start:end] = closest
                outputs['triangle_indices'][start:end] = triangles
                outputs['attribution_ambiguous'][start:end] = ambiguous
                _stage(progress, f'Preparing result batch {end:,}/{count:,}')
            for output in outputs.values():
                output.flush()
            warnings = ['Unsigned point-to-surface distances are suspected deviations; unobserved surfaces remain unassessed.',
                        'Triangle attribution is engine-selected and not proof of unique ownership; boundary attribution is unresolved.']
            mapped_arrays = [points, records, *outputs.values()]
            def cleanup():
                for array in mapped_arrays:
                    mapping_handle = getattr(array, '_mmap', None)
                    if mapping_handle is not None and not mapping_handle.closed:
                        mapping_handle.close()
                staging.cleanup()
            return dict(points=points, **outputs, sample_count=count, engine=measured['engine'],
                        tolerance_mm=tolerance_mm, voxel_mm=voxel_mm, max_points=None, bounds=bounds,
                        sampling=sampling, warnings=warnings, duration_s=time.perf_counter() - started,
                        _cleanup=cleanup)
        except Exception:
            for array in [points, records, *outputs.values()]:
                mapping_handle = getattr(array, '_mmap', None)
                if mapping_handle is not None and not mapping_handle.closed:
                    mapping_handle.close()
            staging.cleanup()
            raise
    _stage(progress, 'Measuring exact cloud-to-mesh distances with CCCoreLib')
    measured = c2m.measure(vertices, faces, points)
    triangles = measured['triangle_indices']
    closest = measured['closest_points']
    selected = vertices[faces[triangles]]
    area = np.linalg.norm(np.cross(selected[:, 1] - selected[:, 0], selected[:, 2] - selected[:, 0]), axis=1)
    if (area == 0).any():
        raise ValueError('Native C2M selected a degenerate triangle')
    ambiguous = np.zeros(len(points), dtype=bool)
    for edge in range(3):
        start = selected[:, edge]
        vector = selected[:, (edge + 1) % 3] - start
        length2 = np.einsum('ij,ij->i', vector, vector)
        if (length2 == 0).any():
            raise ValueError('Native C2M selected a degenerate triangle')
        fraction = np.clip(np.einsum('ij,ij->i', closest - start, vector) / length2, 0, 1)
        distance = np.linalg.norm(closest - (start + vector * fraction[:, None]), axis=1)
        ambiguous |= distance <= c2m.MAX_ROUNDING_ERROR_M
    identifiers = mapping[triangles].copy()
    identifiers[ambiguous] = -1
    distances = measured['distances_m'] * 1000
    warnings = ['Unsigned point-to-surface distances are suspected deviations; unobserved surfaces remain unassessed.',
                'Triangle attribution is engine-selected and not proof of unique ownership; boundary attribution is unresolved.']
    return dict(points=points.tolist(), distances_mm=distances.tolist(), element_indices=identifiers.tolist(),
                closest_points=closest.tolist(), triangle_indices=triangles.tolist(), attribution_ambiguous=ambiguous.tolist(),
                suspect=(distances > tolerance_mm).tolist(), sample_count=len(points), engine=measured['engine'],
                tolerance_mm=tolerance_mm, voxel_mm=voxel_mm, max_points=max_points, bounds=bounds,
                sampling=sampling, warnings=warnings,
                duration_s=time.perf_counter() - started)
