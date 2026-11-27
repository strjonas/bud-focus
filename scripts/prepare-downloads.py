#!/usr/bin/env python3
"""Copy this version's packaged builds, if any, into owner-protected Worker assets.

Optional: a server without packaged copies redirects downloads to the public
GitHub release of the same version (DOWNLOADS_URL in apps/server/types.ts).
"""
from pathlib import Path
import hashlib, json, shutil
from version import VERSION

root = Path(__file__).resolve().parent.parent
releases = root / '.local/releases'
target = root / 'apps/web/dist/_downloads'
names = [f'Bud-Android-{VERSION}.apk', f'Bud-Chrome-{VERSION}.zip', f'Bud-Mac-{VERSION}.zip', f'Bud-Mac-{VERSION}-filter.zip']
for name in names:
    source = releases / name
    if not source.exists():
        print(f'Not packaged here, will redirect to the public release: {name}')
        continue
    metadata = json.loads((releases / (name + '.json')).read_text())
    if name.endswith('-filter.zip') and not (metadata.get('notarized') and metadata.get('signing') == 'developer-id'):
        raise SystemExit('System-filter download must be notarized.')
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if digest != metadata['sha256'] or source.stat().st_size != metadata['bytes']:
        raise SystemExit(f'Release integrity check failed: {name}')
    if source.stat().st_size > 25 * 1024 * 1024:
        raise SystemExit(f'Release exceeds the Worker asset size limit: {name}')
    target.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target / name)
    print(f'Packaged owner-only download: {name}')
