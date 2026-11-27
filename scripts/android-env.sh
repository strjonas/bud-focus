#!/bin/sh
# Usage: scripts/android-env.sh <sdkmanager|adb|emulator|gradle command> [args...]
set -eu
BUD_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
export JAVA_HOME="$BUD_ROOT/.local/jdk-21/Contents/Home"
export ANDROID_HOME="$BUD_ROOT/.local/android-sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_USER_HOME="$BUD_ROOT/.local/android-user"
export ANDROID_AVD_HOME="$BUD_ROOT/.local/avd"
export GRADLE_USER_HOME="$BUD_ROOT/.local/gradle"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
exec "$@"
