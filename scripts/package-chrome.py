#!/usr/bin/env python3
"""Package only the built extension, with the manifest at the ZIP root."""
from pathlib import Path
import hashlib, json, zipfile
from version import VERSION

root = Path(__file__).resolve().parent.parent
source = root / 'apps/chrome/dist'
if not (source / 'manifest.json').is_file():
    raise SystemExit('Run pnpm build:chrome first.')
releases = root / '.local/releases'
releases.mkdir(parents=True, exist_ok=True)
archive = releases / f'Bud-Chrome-{VERSION}.zip'
with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED) as output:
    for file in sorted(source.rglob('*')):
        if file.is_file():
            output.write(file, file.relative_to(source))
metadata = {'version':VERSION, 'bytes':archive.stat().st_size, 'sha256':hashlib.sha256(archive.read_bytes()).hexdigest()}
(releases / (archive.name + '.json')).write_text(json.dumps(metadata, indent=2) + '\n')
print('Packaged:', archive)
