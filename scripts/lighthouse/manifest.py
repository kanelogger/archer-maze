"""Run after the web build and before packaging the offline ZIP."""
import hashlib
import json
import os
from pathlib import Path

root = Path('dist')
files = {
    path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
    for path in sorted(root.rglob('*'))
    if path.is_file() and path.name not in ('release.json', 'ArcherMaze.zip')
}
release = dict(run=int(os.environ['GITHUB_RUN_NUMBER']), sha=os.environ['GITHUB_SHA'], files=files)
(root / 'release.json').write_text(json.dumps(release))
