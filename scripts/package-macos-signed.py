#!/usr/bin/env python3
"""Build, sign and notarize Bud for Mac with the opt-in system-wide website filter.

Needs the Apple Developer Program (only for whoever signs; users of the
notarized build need nothing). Prerequisites, all checked by --check:

  * a "Developer ID Application" signing identity in the login keychain
  * Developer ID provisioning profiles with the Network Extensions and System
    Extension capabilities, saved as
      .local/signing/app.provisionprofile     (App ID <bundle id>)
      .local/signing/filter.provisionprofile  (App ID <bundle id>.filter)
  * notarization credentials stored once with
      xcrun notarytool store-credentials bud

Usage:
  python3 scripts/package-macos-signed.py --check     # report what is missing
  python3 scripts/package-macos-signed.py --assemble  # unsigned bundle, structure only
  python3 scripts/package-macos-signed.py --sign-only # verify signed bundle before notarization
  python3 scripts/package-macos-signed.py             # sign, notarize, staple, zip

Environment: BUD_BUNDLE_ID (default dev.bud.app), BUD_SIGN_IDENTITY (default:
the first Developer ID Application identity). No secret is printed.
"""
from pathlib import Path
import datetime, hashlib, json, os, plistlib, re, shutil, subprocess, sys

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / '.local/swift-build'
SIGNING = ROOT / '.local/signing'
RELEASES = ROOT / '.local/releases'
from version import VERSION, BUILD as BUILD_NUMBER
BUNDLE = os.environ.get('BUD_BUNDLE_ID', 'dev.bud.app')
FILTER = BUNDLE + '.filter'
NOTARY_PROFILE = 'bud'


def run(*args, **kw):
    return subprocess.run(args, check=True, **kw)


def identity():
    wanted = os.environ.get('BUD_SIGN_IDENTITY')
    out = subprocess.run(['security', 'find-identity', '-v', '-p', 'codesigning'],
                         capture_output=True, text=True).stdout
    names = re.findall(r'"(Developer ID Application: [^"]+)"', out)
    if wanted:
        return wanted if wanted in names else None
    return names[0] if names else None


def team(name):
    match = re.search(r'\(([A-Z0-9]{10})\)$', name or '')
    return match.group(1) if match else None


def profile(path):
    """The decoded provisioning profile, or None."""
    if not path.is_file():
        return None
    out = subprocess.run(['security', 'cms', '-D', '-i', str(path)], capture_output=True)
    return plistlib.loads(out.stdout) if out.returncode == 0 else None


def check(require_notary=True):
    name = identity()
    team_id = team(name)
    problems = []
    print(('✓ ' if name else '✗ ') + 'Developer ID Application identity' + (f' (team {team_id})' if team_id else ''))
    if not name:
        problems.append('Install a Developer ID Application certificate (Xcode → Settings → Accounts → Manage Certificates).')
    for file, app_id in (('app.provisionprofile', BUNDLE), ('filter.provisionprofile', FILTER)):
        p = profile(SIGNING / file)
        ok = False
        if p:
            ents = p.get('Entitlements', {})
            ne = ents.get('com.apple.developer.networking.networkextension', [])
            expires = p.get('ExpirationDate')
            ok = (isinstance(expires, datetime.datetime) and expires > datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
                  and p.get('TeamIdentifier') == [team_id]
                  and ents.get('com.apple.application-identifier') == f'{team_id}.{app_id}'
                  and 'content-filter-provider-systemextension' in ne
                  and (file != 'app.provisionprofile' or ents.get('com.apple.developer.system-extension.install')))
        print(('✓ ' if ok else '✗ ') + f'{file} for {app_id}')
        if not ok:
            problems.append(f'Create a Developer ID profile for App ID {app_id} with Network Extensions'
                            + (' and System Extension' if file == 'app.provisionprofile' else '')
                            + f' and save it as .local/signing/{file}.')
    if require_notary:
        result = subprocess.run(['xcrun', 'notarytool', 'history', '--keychain-profile', NOTARY_PROFILE],
                                capture_output=True, text=True)
        notary = result.returncode == 0
        print(('✓ ' if notary else '✗ ') + f'notarization access ("{NOTARY_PROFILE}")')
        if not notary:
            if 'No Keychain password item found' in result.stderr:
                problems.append(f'Check profile {NOTARY_PROFILE} with normal login-Keychain access first; a restricted execution context can report a saved profile as missing. Re-save credentials only if your own Terminal also cannot access it.')
            else:
                problems.append('Notarization access could not be verified. Check network/service availability and the existing Keychain profile; no credential reset is assumed.')
    else:
        print('Notarization access is not required for --sign-only.')
    for line in problems:
        print('  →', line)
    return not problems, name, team_id


def entitlements(team_id, kind):
    value = {
        'com.apple.developer.networking.networkextension': ['content-filter-provider-systemextension'],
    }
    if kind == 'app':
        value['com.apple.developer.system-extension.install'] = True
    else:
        value['com.apple.security.app-sandbox'] = True
    path = SIGNING / f'{kind}.entitlements'
    SIGNING.mkdir(parents=True, exist_ok=True)
    path.write_bytes(plistlib.dumps(value))
    return path


def assemble(team_id):
    run('swift', 'build', '--package-path', str(ROOT / 'apps/macos'), '--scratch-path', str(BUILD), '-c', 'release')
    out = RELEASES / 'signed' / 'Bud.app'
    if out.exists():
        shutil.rmtree(out)
    contents = out / 'Contents'
    (contents / 'MacOS').mkdir(parents=True)
    (contents / 'Resources').mkdir()
    shutil.copy2(BUILD / 'release/Bud', contents / 'MacOS/Bud')
    with (contents / 'Info.plist').open('wb') as f:
        plistlib.dump({'CFBundleName': 'Bud', 'CFBundleDisplayName': 'Bud', 'CFBundleExecutable': 'Bud',
                       'CFBundleIdentifier': BUNDLE, 'CFBundlePackageType': 'APPL',
                       'CFBundleShortVersionString': VERSION, 'CFBundleVersion': BUILD_NUMBER,
                       'LSMinimumSystemVersion': '14.0', 'LSUIElement': True, 'CFBundleIconFile': 'Bud.icns',
                       'NSPrincipalClass': 'NSApplication',
                       'CFBundleURLTypes': [{'CFBundleURLName': 'dev.bud.pair', 'CFBundleURLSchemes': ['bud']}]}, f)
    shutil.copy2(ROOT / 'apps/macos/Resources/Bud.icns', contents / 'Resources/Bud.icns')
    launcher = contents / 'Resources/native-host'
    launcher.write_text('#!/bin/sh\nBUD_RESOURCES=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1\n'
                        'exec "$BUD_RESOURCES/../MacOS/Bud" --native-host "$@"\n')
    launcher.chmod(0o755)
    shutil.copy2(ROOT / 'apps/chrome/extension-id.txt', contents / 'Resources/extension-id.txt')
    ext = contents / f'Library/SystemExtensions/{FILTER}.systemextension/Contents'
    (ext / 'MacOS').mkdir(parents=True)
    shutil.copy2(BUILD / 'release/BudFilter', ext / f'MacOS/{FILTER}')
    with (ext / 'Info.plist').open('wb') as f:
        plistlib.dump({'CFBundleName': 'Bud website filter', 'CFBundleExecutable': FILTER,
                       'CFBundleIdentifier': FILTER, 'CFBundlePackageType': 'SYSX',
                       'CFBundleShortVersionString': VERSION, 'CFBundleVersion': BUILD_NUMBER,
                       'LSMinimumSystemVersion': '14.0',
                       'NSSystemExtensionUsageDescription':
                           'Blocks the websites of your Bud focus commitments in every browser.',
                       # No custom XPC service: NEMachServiceName is omitted.
                       # If declared, macOS requires its matching App Group entitlement.
                       'NetworkExtension': {
                           'NEProviderClasses': {
                               'com.apple.networkextension.filter-data': 'BudFilter.FilterDataProvider'}}}, f)
    return out


def main():
    if '--check' in sys.argv:
        sys.exit(0 if check()[0] else 1)
    if '--assemble' in sys.argv:
        app = assemble(team(identity()))
        print('Assembled (unsigned, for structure checks only):', app)
        return
    ready, name, team_id = check(require_notary='--sign-only' not in sys.argv)
    if not ready:
        sys.exit('Prerequisites missing; nothing was signed.')
    app = assemble(team_id)
    ext = next((app / 'Contents/Library/SystemExtensions').iterdir())
    shutil.copy2(SIGNING / 'filter.provisionprofile', ext / 'Contents/embedded.provisionprofile')
    shutil.copy2(SIGNING / 'app.provisionprofile', app / 'Contents/embedded.provisionprofile')
    sign = ['codesign', '--force', '--options', 'runtime', '--timestamp', '--sign', name]
    run(*sign, '--entitlements', str(entitlements(team_id, 'filter')), str(ext))
    run(*sign, '--entitlements', str(entitlements(team_id, 'app')), str(app))
    run('codesign', '--verify', '--deep', '--strict', str(app))
    if '--sign-only' in sys.argv:
        print('Signed and verified (not notarized):', app)
        return
    upload = RELEASES / 'signed' / 'Bud-notarize.zip'
    run('ditto', '-c', '-k', '--keepParent', str(app), str(upload))
    run('xcrun', 'notarytool', 'submit', str(upload), '--keychain-profile', NOTARY_PROFILE, '--wait')
    run('xcrun', 'stapler', 'staple', str(app))
    run('spctl', '--assess', '--type', 'execute', str(app))
    archive = RELEASES / f'Bud-Mac-{VERSION}-filter.zip'
    run('ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', str(app), str(archive))
    upload.unlink()
    meta = {'version': VERSION, 'signing': 'developer-id', 'notarized': True, 'filter': True,
            'bytes': archive.stat().st_size, 'sha256': hashlib.sha256(archive.read_bytes()).hexdigest()}
    (RELEASES / (archive.name + '.json')).write_text(json.dumps(meta, indent=2) + '\n')
    print('Notarized:', archive)
    print('Install: move Bud.app to /Applications (system extensions only activate from there).')


if __name__ == '__main__':
    main()
