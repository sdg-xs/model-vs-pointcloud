"""Write a copy of a binary PLY with scanner-style offset comments; vertex bytes are copied unchanged.

    python -m hemyrso.ply_offset SOURCE OUTPUT --offset X Y Z

Project coordinates = vertex + offset. Float32 vertices stay small and precise, and the
double-precision offset carries the large shared coordinates (as LAS offsets do).
"""
import argparse
import hashlib
import math
import shutil

from .geometry import OFFSET_COMMENTS, _ply_header

NOTE = 'comment hemyrso_offset project_metres_z_up = vertex + offset'


def write_offset_ply(source, output, offset, note=None):
    offset = [float(value) for value in offset]
    if len(offset) != 3 or not all(math.isfinite(value) for value in offset):
        raise ValueError('Offset must be three finite metre values')
    lines, start = _ply_header(source)
    if 'format binary_little_endian 1.0' not in lines:
        raise ValueError('Only binary little-endian PLY files are supported')
    kept = [line for line in lines if not (line.startswith('comment ') and
            (line.split()[1:2] or [''])[0].lower() in OFFSET_COMMENTS + ('hemyrso_offset',))]
    first_element = next((i for i, line in enumerate(kept) if line.startswith('element ')), None)
    if first_element is None:
        raise ValueError('PLY header has no element')
    added = [f'comment {axis} {value!r}' for axis, value in zip(OFFSET_COMMENTS, offset)] + [NOTE]
    if note:
        added.append('comment ' + ' '.join(note.split()))
    header = '\n'.join(['ply', *kept[:first_element], *added, *kept[first_element:], 'end_header']) + '\n'
    digest = hashlib.sha256()
    with open(source, 'rb') as src, open(output, 'xb') as dst:
        dst.write(header.encode('ascii'))
        src.seek(start)
        for chunk in iter(lambda: src.read(16 * 1024 * 1024), b''):
            digest.update(chunk)
            dst.write(chunk)
    return dict(offset=offset, header=header, payload_sha256=digest.hexdigest())


def payload_sha256(path):
    _, start = _ply_header(path)
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        stream.seek(start)
        for chunk in iter(lambda: stream.read(16 * 1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('source')
    parser.add_argument('output', help='new file; an existing file is never overwritten')
    parser.add_argument('--offset', nargs=3, type=float, required=True, metavar=('X', 'Y', 'Z'))
    parser.add_argument('--note', help='extra header comment, e.g. where the offset came from')
    args = parser.parse_args(argv)
    result = write_offset_ply(args.source, args.output, args.offset, args.note)
    print(result['header'], end='')
    print('payload sha256', result['payload_sha256'])


if __name__ == '__main__':
    main()
