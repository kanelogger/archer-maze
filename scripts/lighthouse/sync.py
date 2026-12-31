"""Install a verified Pages build in the current working directory."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor

ORIGIN = 'https://kanelogger.github.io/archer-maze/'
LIVE = Path('live')
CACHE = Path('.cache')
MAX_MANIFEST_BYTES = 128000
MAX_FILE_BYTES = 32 * 1024 * 1024
_LOCK_GUARD = threading.Lock()
_FILE_LOCKS = {}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def file_lock(checksum):
    with _LOCK_GUARD:
        lock = _FILE_LOCKS.get(checksum)
        if lock is None:
            lock = threading.Lock()
            _FILE_LOCKS[checksum] = lock
        return lock


def fetch_manifest():
    return subprocess.check_output([
        'curl', '-fsS', '--connect-timeout', '20', '--max-time', '60',
        '--retry', '3', '--retry-all-errors', '--retry-delay', '2',
        '--max-filesize', str(MAX_MANIFEST_BYTES), ORIGIN + 'release.json',
    ])


def download_cached(name, expected_sha):
    with file_lock(expected_sha):
        cached = CACHE / expected_sha
        part = CACHE / f'{expected_sha}.part'
        if cached.is_file():
            if digest(cached) == expected_sha:
                return cached
            cached.unlink(missing_ok=True)
        for attempt in range(4):
            if part.is_file():
                if part.stat().st_size > MAX_FILE_BYTES:
                    part.unlink(missing_ok=True)
                elif digest(part) == expected_sha:
                    part.replace(cached)
                    return cached
            result = subprocess.run([
                'curl', '-fsS', '--connect-timeout', '20',
                '--speed-limit', '512', '--speed-time', '45',
                '--max-time', '480', '--max-filesize', str(MAX_FILE_BYTES),
                '-C', '-', '-o', str(part), ORIGIN + name,
            ], check=False)
            if part.is_file():
                size = part.stat().st_size
                if size <= MAX_FILE_BYTES and digest(part) == expected_sha:
                    part.replace(cached)
                    print('Cached', name, flush=True)
                    return cached
                if size > MAX_FILE_BYTES:
                    part.unlink(missing_ok=True)
            if result.returncode == 0 or result.returncode in (22, 33):
                part.unlink(missing_ok=True)
            if attempt < 3:
                time.sleep(2 * (attempt + 1))
        raise RuntimeError(f'Failed to download verified {name}')


def sync():
    manifest = json.loads(fetch_manifest())
    run, sha, files = manifest['run'], manifest['sha'], manifest['files']
    if type(run) != int or run < 1 or not re.fullmatch('[0-9a-f]{40}', sha):
        raise ValueError('Invalid release')
    if 'index.html' not in files or len(files) > 512:
        raise ValueError('Invalid file list')
    for name, checksum in files.items():
        if not re.fullmatch(r'(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*', name):
            raise ValueError('Unsafe filename')
        if not re.fullmatch('[0-9a-f]{64}', checksum):
            raise ValueError('Invalid hash')
    previous = LIVE.resolve()
    dest = Path(f'build-{run}-{sha}')
    if previous.name.startswith('build-') and int(previous.name.split('-')[1]) >= run:
        return

    CACHE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir='.') as tmp:
        stage = Path(tmp) / 'site'
        stage.mkdir()

        def install(name):
            checksum = files[name]
            source = LIVE / name
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.is_file() and digest(source) == checksum:
                shutil.copyfile(source, target)
            else:
                cached = download_cached(name, checksum)
                shutil.copyfile(cached, target)
            if digest(target) != checksum:
                raise ValueError('Checksum mismatch: ' + name)

        with ThreadPoolExecutor(2) as pool:
            list(pool.map(install, files))
        if json.loads(fetch_manifest()) != manifest:
            raise ValueError('Release changed during download')
        (stage / 'release.json').write_text(json.dumps(manifest))
        if dest.exists():
            shutil.rmtree(dest)  # interrupted before symlink switch
        stage.rename(dest)
        link = Path(tmp) / 'next'
        link.symlink_to(dest)
        link.replace(LIVE)
    print('Published', sha, flush=True)
    shutil.rmtree(CACHE, ignore_errors=True)
    for old in Path('.').glob('build-*'):
        if re.fullmatch(r'build-[0-9]+-[0-9a-f]{40}', old.name) and old.resolve() not in (previous, dest.resolve()):
            shutil.rmtree(old)


if __name__ == '__main__':
    os.umask(0o022)
    sync()
