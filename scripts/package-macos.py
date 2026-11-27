#!/usr/bin/env python3
"""Build an ad-hoc-signed, relocatable Apple Silicon test bundle and ZIP."""
from pathlib import Path
import hashlib, json, plistlib, shutil, subprocess
from version import VERSION, BUILD

root = Path(__file__).resolve().parent.parent
build = root / '.local/swift-build'
subprocess.run(['swift', 'build', '--package-path', str(root / 'apps/macos'), '--scratch-path', str(build), '-c', 'release'], check=True)
releases = root / '.local/releases'
folder = releases / 'Bud.app/Contents'
(folder / 'MacOS').mkdir(parents=True, exist_ok=True)
(folder / 'Resources').mkdir(exist_ok=True)
binary = folder / 'MacOS/Bud'
shutil.copy2(build / 'release/Bud', binary)
binary.chmod(0o755)
with (folder / 'Info.plist').open('wb') as file:
    plistlib.dump({'CFBundleName':'Bud', 'CFBundleDisplayName':'Bud', 'CFBundleExecutable':'Bud', 'CFBundleIdentifier':'dev.bud.app',
                  'CFBundlePackageType':'APPL', 'CFBundleShortVersionString':VERSION, 'CFBundleVersion':BUILD, 'LSMinimumSystemVersion':'14.0',
                  'CFBundleIconFile':'Bud.icns', 'LSUIElement':True, 'NSPrincipalClass':'NSApplication',
                  'CFBundleURLTypes':[{'CFBundleURLName':'dev.bud.pair','CFBundleURLSchemes':['bud']}]}, file)
shutil.copy2(root / 'apps/macos/Resources/Bud.icns', folder / 'Resources/Bud.icns')
launcher = folder / 'Resources/native-host'
launcher.write_text('#!/bin/sh\nBUD_RESOURCES=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1\nexec "$BUD_RESOURCES/../MacOS/Bud" --native-host "$@"\n')
launcher.chmod(0o755)
shutil.copy2(root / 'apps/chrome/extension-id.txt', folder / 'Resources/extension-id.txt')
subprocess.run(['codesign', '--force', '--sign', '-', '--identifier', 'dev.bud.app', str(folder.parent)], check=True)
subprocess.run(['codesign', '--verify', '--strict', str(folder.parent)], check=True)
archive = releases / f'Bud-Mac-{VERSION}.zip'
subprocess.run(['ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(folder.parent), str(archive)], check=True)
metadata = {'version':VERSION, 'architecture':'arm64', 'signing':'ad-hoc', 'minMacOS':'14.0',
            'bytes':archive.stat().st_size, 'sha256':hashlib.sha256(archive.read_bytes()).hexdigest()}
(releases / (archive.name + '.json')).write_text(json.dumps(metadata, indent=2) + '\n')
print('Packaged:', archive)
