"""Metre-based import, rigid alignment, and unsigned triangle-surface measurement."""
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


def _sample(points, voxel, maximum):
    if not len(points):
        return points
    # First point per origin-anchored voxel; stable source order, evenly spaced cap.
    _, indices = np.unique(np.floor(points / voxel), axis=0, return_index=True)
    points = points[np.sort(indices)]
    if len(points) > maximum:
        points = points[np.linspace(0, len(points) - 1, maximum, dtype=np.int64)]
    return points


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


def load_e57(path, progress=None, voxel_m=.02, max_points=250000):
    import pye57

    _settings(voxel_m, max_points)
    retained = np.empty((0, 3), dtype=np.float64)
    stations, warnings = [], []
    declared_count = valid_count = 0
    lower, upper = np.full(3, np.inf), np.full(3, -np.inf)
    with pye57.E57(str(path)) as reader:
        for index in range(reader.scan_count):
            _stage(progress, f'Decoding E57 station {index + 1}/{reader.scan_count}, pose applied by reader')
            declared = int(reader.get_header(index).point_count)
            # pye57 0.4.19 filters invalid states and applies quaternion + translation here.
            data = reader.read_scan(index, transform=True, ignore_missing_fields=True)
            points = np.column_stack([data[f'cartesian{axis}'] for axis in 'XYZ'])
            points = points[np.isfinite(points).all(axis=1)]
            valid = len(points)
            declared_count += declared
            valid_count += valid
            stations.append(dict(index=index, declared=declared, valid=valid))
            if valid:
                lower = np.minimum(lower, points.min(axis=0))
                upper = np.maximum(upper, points.max(axis=0))
            for start in range(0, valid, 100000):
                retained = _sample(np.concatenate([retained, points[start:start + 100000]]), voxel_m, max_points)
            del data, points
    if not valid_count:
        raise ValueError('No valid finite E57 points')
    warnings.append('Bounded analysis sample: first point per origin-anchored voxel, source order; evenly spaced cap after each 100000-point chunk. Full stations are decoded in memory by pye57.')
    return dict(points=retained, bounds=[lower.tolist(), upper.tolist()], stations=stations,
                declared_count=declared_count, valid_count=valid_count, excluded_count=declared_count - valid_count,
                sample_count=len(retained), voxel_m=voxel_m, max_points=max_points, warnings=warnings)


def compare(vertices, faces, triangle_elements, points, matrix, bounds=None, tolerance_mm=20., voxel_mm=20., max_points=100000, progress=None):
    import trimesh

    started = time.perf_counter()
    _settings(voxel_mm, max_points)
    if not np.isfinite(tolerance_mm) or tolerance_mm <= 0:
        raise ValueError('Tolerance must be positive and finite')
    vertices = _points(vertices, 'vertices')
    raw_faces = np.asarray(faces)
    faces = np.asarray(faces, dtype=np.int64)
    mapping = np.asarray(triangle_elements, dtype=np.int64)
    if (not len(vertices) or faces.ndim != 2 or faces.shape[1] != 3 or not len(faces) or
            not np.array_equal(raw_faces, faces) or faces.min() < 0 or faces.max() >= len(vertices) or
            mapping.shape != (len(faces),) or (mapping < 0).any()):
        raise ValueError('Empty or invalid triangle geometry and element mapping')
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
