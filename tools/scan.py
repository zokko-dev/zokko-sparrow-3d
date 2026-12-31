"""Keeps private details of this computer out of the release files. Run by tools/release.sh with uv.

scan.py clean FOLDER FILE...    blanks out the folders that Blender and Unreal Engine write into their files
scan.py check FOLDER FILE...    fails if a file still holds the user name, the computer name, an email address or a folder of this computer"""
import io, os, re, socket, subprocess, sys, zipfile
from concurrent.futures import ProcessPoolExecutor
import zstandard

ZSTD = b'\x28\xb5\x2f\xfd'


def unpack(data):
    return zstandard.ZstdDecompressor().stream_reader(io.BytesIO(data), read_across_frames=True).read() if data[:4] == ZSTD else data


def clean(folder, *files):
    for file in files:
        packed = open(file, 'rb').read()
        data = before = unpack(packed)
        for path in sorted({os.path.realpath(folder), folder, os.path.expanduser('~')}, key=len, reverse=True):
            # Only the folder itself, and with the same length. What follows may already belong to something else
            for form in ('utf-8', 'utf-16le'):
                data = data.replace(path.encode(form), ('/' * len(path)).encode(form))
        if data == before:
            continue
        with open(file, 'wb') as f:
            f.write(zstandard.ZstdCompressor(level=9, threads=-1).compress(data) if packed[:4] == ZSTD else data)


def private(folder):
    home = os.path.expanduser('~')
    mail = subprocess.run(['git', 'config', '--get-all', 'user.email'], capture_output=True, text=True).stdout.split()
    author = subprocess.run(['git', 'config', '--get-all', 'user.name'], capture_output=True, text=True).stdout.split()
    # A short user name turns up in binary data by chance, so look for it as part of a path
    words = {home, home.lstrip('/'), 'Users/', os.path.realpath(folder), folder, '/private/', 'scratchpad', socket.gethostname().split('.')[0], *mail, *author}
    # The first part of a two-part name, such as "name" in "name-dev"
    words |= {re.split(r'[-_.]', w)[0] for w in author if len(re.split(r'[-_.]', w)[0]) > 3}
    return sorted(w for w in words if len(w) > 3)


def look(name, data, words):
    """The private words in one file, each with the text around it"""
    if name.endswith('/LICENSE'):  # has to name the copyright holder
        return []
    data = name.encode() + b'\0' + unpack(data)
    low, out = data.lower(), []
    for word in words:
        for form in (word.lower().encode(), word.lower().encode('utf-16le')):
            at = low.find(form)
            if at >= 0:
                out.append(f'  {name}: "{word}" in {data[max(0, at - 60):at + len(form) + 80]}')
    return out


def check(folder, *files):
    words, bad, pool = private(folder), 0, ProcessPoolExecutor()
    for file in files:
        if file.endswith('.zip'):
            pack = zipfile.ZipFile(file)
            assert pack.testzip() is None, file
            parts = [(n, pack.read(n)) for n in pack.namelist() if not n.endswith('/')]
        else:
            parts = [(os.path.basename(file), open(file, 'rb').read())]
        hits = [x for r in [pool.submit(look, n, d, words) for n, d in parts] for x in r.result()]
        print(*hits, f'{os.path.basename(file)}: {len(parts)} files, {len(hits) or "no"} private details', sep='\n')
        bad += len(hits)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    dict(clean=clean, check=check)[sys.argv[1]](*sys.argv[2:])
