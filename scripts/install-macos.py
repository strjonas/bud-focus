#!/usr/bin/env python3
"""Build and install the Mac app and Chrome native host for the current user."""
from pathlib import Path
import json, plistlib, shutil, subprocess, sys
from version import VERSION, BUILD

ROOT = Path(__file__).resolve().parent.parent
SWIFT_BUILD = ROOT / '.local' / 'swift-build'
# Keep updates on the notarized installation once the owner chose that build.
signed = '--signed' in sys.argv or ('--adhoc' not in sys.argv and Path('/Applications/Bud.app/Contents/Library/SystemExtensions/dev.bud.app.filter.systemextension').exists())
folder = (Path('/Applications') if signed else Path.home() / 'Applications') / 'Bud.app' / 'Contents'
if signed:
    source = ROOT / '.local/releases/signed/Bud.app'
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(source)], check=True)
    subprocess.run(['spctl', '--assess', '--type', 'execute', str(source)], check=True)
    subprocess.run(['xcrun', 'stapler', 'validate', str(source)], check=True)
    subprocess.run(['ditto', str(source), str(folder.parent)], check=True)
else:
    subprocess.run(['swift','build','--package-path',str(ROOT/'apps/macos'),'--scratch-path',str(SWIFT_BUILD),'-c','release'],check=True)
    (folder/'MacOS').mkdir(parents=True,exist_ok=True)
    (folder/'Resources').mkdir(exist_ok=True)
    binary = folder/'MacOS'/'Bud'
    shutil.copy2(SWIFT_BUILD/'release'/'Bud',binary)
    binary.chmod(0o755)
    with (folder/'Info.plist').open('wb') as file:
        plistlib.dump({'CFBundleName':'Bud','CFBundleDisplayName':'Bud','CFBundleExecutable':'Bud','CFBundleIdentifier':'dev.bud.app',
                      'CFBundlePackageType':'APPL','CFBundleShortVersionString':VERSION,'CFBundleVersion':BUILD,'LSMinimumSystemVersion':'14.0',
                      'CFBundleIconFile':'Bud.icns','LSUIElement':True,'NSPrincipalClass':'NSApplication',
                      'CFBundleURLTypes':[{'CFBundleURLName':'dev.bud.pair','CFBundleURLSchemes':['bud']}]},file)
launcher=folder/'Resources'/'native-host'
if not signed:
    old_launcher=folder/'MacOS'/'native-host'
    if old_launcher.exists(): old_launcher.unlink()
    shutil.copy2(ROOT/'apps/macos/Resources/Bud.icns',folder/'Resources/Bud.icns')
    launcher=folder/'Resources'/'native-host'
    launcher.write_text('#!/bin/sh\nBUD_RESOURCES=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1\nexec "$BUD_RESOURCES/../MacOS/Bud" --native-host "$@"\n')
    launcher.chmod(0o755)
    shutil.copy2(ROOT/'apps/chrome/extension-id.txt',folder/'Resources'/'extension-id.txt')
    subprocess.run(['codesign','--force','--sign','-','--identifier','dev.bud.app',str(folder.parent)],check=True)
host=Path.home()/'Library'/'Application Support'/'Google'/'Chrome'/'NativeMessagingHosts'/'dev.bud.host.json'
host.parent.mkdir(parents=True,exist_ok=True)
extension=(ROOT/'apps/chrome/extension-id.txt').read_text().strip()
host.write_text(json.dumps({'name':'dev.bud.host','description':'Bud local schedule broker','path':str(launcher),'type':'stdio',
                            'allowed_origins':['chrome-extension://'+extension+'/']},indent=2)+'\n')
host.chmod(0o600)
print('Installed:',folder.parent)
print('Chrome native host:',host)
print('Load the unpacked extension from:',ROOT/'apps/chrome/dist')
login=Path.home()/'Library'/'LaunchAgents'/'dev.bud.login.plist'
login.parent.mkdir(parents=True,exist_ok=True)
with login.open('wb') as file:
    plistlib.dump({'Label':'dev.bud.login','ProgramArguments':['/usr/bin/open',str(folder.parent)],
                  'RunAtLoad':True,'LimitLoadToSessionType':'Aqua'},file)
login.chmod(0o600)
print('Start at login:',login)
