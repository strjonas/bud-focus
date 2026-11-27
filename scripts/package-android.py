#!/usr/bin/env python3
"""Copy a built Android APK into .local/releases with SHA-256/size metadata.

  pnpm build:android:release && python3 scripts/package-android.py --release
  pnpm build:android         && python3 scripts/package-android.py   (debug, private testing)

A release build needs a signing key (see apps/android/app/build.gradle.kts).
Debug builds are signed with this machine's debug key: never publish them.
"""
from pathlib import Path
import hashlib, json, shutil, sys
from version import VERSION, BUILD

root = Path(__file__).resolve().parent.parent
release = '--release' in sys.argv
kind = 'release' if release else 'debug'
source = root / f'apps/android/app/build/outputs/apk/{kind}/app-{kind}.apk'
if not source.exists():
    raise SystemExit(f'{source.relative_to(root)} is missing. Build it first.')
folder = root / '.local/releases'
folder.mkdir(parents=True, exist_ok=True)
apk = folder / (f'Bud-Android-{VERSION}.apk' if release else f'Bud-Android-{VERSION}-debug.apk')
shutil.copy2(source, apk)
digest = hashlib.sha256(apk.read_bytes()).hexdigest()
metadata = {'name': 'Bud', 'version': VERSION, 'build': int(BUILD), 'signing': kind,
            'applicationId': 'dev.bud.app', 'minAndroidApi': 28, 'targetAndroidApi': 37,
            'sha256': digest, 'bytes': apk.stat().st_size}
(folder / (apk.name + '.json')).write_text(json.dumps(metadata, indent=2) + '\n')
print(apk)
print('SHA-256:', digest)
