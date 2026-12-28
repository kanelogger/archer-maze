"""Install a verified Pages build in the current working directory."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

ORIGIN = 'https://kanelogger.github.io/archer-maze/'
LIVE = Path('live')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fetch(name, limit):
    return subprocess.check_output([
        'curl', '-fsS', '--max-time', '120', '--retry', '1',
        '--max-filesize', str(limit), ORIGIN + name,
    ])


def sync():
    manifest = json.loads(fetch('release.json', 128000))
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

    with tempfile.TemporaryDirectory(dir='.') as tmp:
        stage = Path(tmp) / 'site'
        stage.mkdir()

        def install(name):
            source = LIVE / name
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.is_file() and digest(source) == files[name]:
                shutil.copyfile(source, target)
            else:
                target.write_bytes(fetch(name, 32 * 1024 * 1024))
            if digest(target) != files[name]:
                raise ValueError('Checksum mismatch: ' + name)

        with ThreadPoolExecutor(4) as pool:
            list(pool.map(install, files))
        if json.loads(fetch('release.json', 128000)) != manifest:
            raise ValueError('Release changed during download')
        (stage / 'release.json').write_text(json.dumps(manifest))
        if dest.exists():
            shutil.rmtree(dest)  # interrupted before symlink switch
        stage.rename(dest)
        link = Path(tmp) / 'next'
        link.symlink_to(dest)
        link.replace(LIVE)
    print('Published', sha, flush=True)
    for old in Path('.').glob('build-*'):
        if re.fullmatch(r'build-[0-9]+-[0-9a-f]{40}', old.name) and old.resolve() not in (previous, dest.resolve()):
            shutil.rmtree(old)


if __name__ == '__main__':
    os.umask(0o022)
    sync()
