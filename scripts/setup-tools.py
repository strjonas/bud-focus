#!/usr/bin/env python3
"""Install project-local Android tooling from official vendor distributions.

Existing Node and Xcode installations are reused. Downloads and SDK files stay
under .local; the bootstrap does not change shell profiles or global Java.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
DOWNLOADS = LOCAL / 'downloads'
SDK = LOCAL / 'android-sdk'
JDK = LOCAL / 'jdk-21'


def download(url, path):
    print(f'Downloading {url.split("/")[2]}: {path.name}', flush=True)
    subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                    '--retry', '2', url, '-o', str(path)], check=True)


def digest(path, algorithm):
    h = hashlib.new(algorithm)
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def verify(path, algorithm, expected):
    if digest(path, algorithm) != expected:
        raise RuntimeError(f'Checksum mismatch for {path.name}; refusing extraction')


def run(command, env=None, input_text=None):
    print('Running:', ' '.join(map(str, command)), flush=True)
    subprocess.run(list(map(str, command)), check=True, env=env,
                   input=input_text, text=True)


def install_java():
    if (JDK / 'Contents/Home/bin/java').exists():
        return
    metadata = DOWNLOADS / 'temurin-21.json'
    download('https://api.adoptium.net/v3/assets/latest/21/hotspot?'
             'architecture=aarch64&image_type=jdk&os=mac&vendor=eclipse', metadata)
    package = json.loads(metadata.read_text())[0]['binary']['package']
    archive = DOWNLOADS / package['name']
    if not archive.exists():
        download(package['link'], archive)
    verify(archive, 'sha256', package['checksum'])
    JDK.mkdir(parents=True, exist_ok=True)
    run(['tar', '-xzf', archive, '--strip-components=1', '-C', JDK])
    if not (JDK / 'Contents/Home/bin/java').exists():
        raise RuntimeError('Java archive has an unexpected layout')


def install_command_line_tools():
    existing = SDK / 'cmdline-tools/latest'
    native_cli = existing / 'bin/android'
    if (existing / 'bin/sdkmanager').exists():
        architecture = subprocess.check_output(['file', str(native_cli)], text=True) if native_cli.exists() else ''
        if 'arm64' in architecture:
            return
        existing.rename(LOCAL / 'previous-command-line-tools')
    metadata = DOWNLOADS / 'android-repository.xml'
    download('https://dl.google.com/android/repository/repository2-3.xml', metadata)
    candidates = []
    for package in ET.parse(metadata).getroot().findall('remotePackage'):
        if not package.attrib['path'].startswith('cmdline-tools;'):
            continue
        channel = package.find('channelRef')
        if channel is not None and channel.attrib.get('ref') != 'channel-0':
            continue
        revision = package.find('revision')
        version = tuple(int(revision.findtext(k, '0')) for k in ('major', 'minor', 'micro'))
        for archive in package.findall('archives/archive'):
            if (archive.findtext('host-os') == 'macosx' and
                    archive.findtext('host-arch') in (None, 'aarch64')):
                complete = archive.find('complete')
                checksum = complete.find('checksum')
                candidates.append((version, complete.findtext('url'),
                                   checksum.attrib['type'], checksum.text))
    _, filename, algorithm, checksum = max(candidates)
    archive = DOWNLOADS / filename
    if not archive.exists():
        download('https://dl.google.com/android/repository/' + filename, archive)
    verify(archive, algorithm, checksum)
    unpack = LOCAL / 'android-unpack'
    unpack.mkdir(exist_ok=True)
    run(['unzip', '-q', '-o', archive, '-d', unpack])
    destination = SDK / 'cmdline-tools/latest'
    destination.parent.mkdir(parents=True, exist_ok=True)
    (unpack / 'cmdline-tools').rename(destination)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--accept-sdk-licenses', action='store_true',
                        help='Accept SDK component licenses for the requested development setup')
    parser.add_argument('--emulator', action='store_true', help='Install and create a Google Play emulator')
    args = parser.parse_args()
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        raise SystemExit('This bootstrap currently targets the MVP development host: Apple Silicon macOS.')
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    install_java()
    install_command_line_tools()
    env = os.environ.copy()
    env.update(JAVA_HOME=str(JDK / 'Contents/Home'), ANDROID_HOME=str(SDK),
               ANDROID_SDK_ROOT=str(SDK), ANDROID_USER_HOME=str(LOCAL / 'android-user'),
               ANDROID_AVD_HOME=str(LOCAL / 'avd'))
    (LOCAL / 'android-user').mkdir(exist_ok=True)
    (LOCAL / 'avd').mkdir(exist_ok=True)
    cli = SDK / 'cmdline-tools/latest/bin/android'
    sdk_command = [cli, '--sdk=' + str(SDK), 'sdk', '--platform=mac_arm64']
    emulator_binary = SDK / 'emulator/emulator'
    if args.emulator and emulator_binary.exists():
        architecture = subprocess.check_output(['file', str(emulator_binary)], text=True)
        if 'arm64' not in architecture:
            run([*sdk_command, 'remove', 'emulator'], env)
    # Android CLI supersedes sdkmanager and no longer has a --licenses step.
    packages = ['platform-tools', 'platforms/android-37.0', 'build-tools/37.0.0']
    if args.emulator:
        packages += ['emulator', 'system-images/android-37.0/google_apis_playstore/arm64-v8a']
    for package in packages:
        run([*sdk_command, 'install', package], env)
    if args.emulator and not (LOCAL / 'avd/bud-pixel.avd').exists():
        run([SDK / 'cmdline-tools/latest/bin/avdmanager', 'create', 'avd', '-n', 'bud-pixel',
             '-k', 'system-images;android-37.0;google_apis_playstore;arm64-v8a', '-d', 'pixel'], env, 'no\n')
    run([JDK / 'Contents/Home/bin/java', '-version'], env)
    run([SDK / 'platform-tools/adb', 'version'], env)


if __name__ == '__main__':
    main()
