// The release version. Keep in sync with package.json (checked by tests);
// packaging scripts, Gradle and the Chrome build read package.json directly.
export const VERSION = "0.5.0";

// Public builds of this version. A server without its own packaged copies
// sends downloads here, so self-hosting does not require building the apps.
export const RELEASES_URL =
  "https://github.com/strjonas/bud-focus/releases/download/v" + VERSION;

export const RELEASE_FILES = {
  android: {
    file: `Bud-Android-${VERSION}.apk`,
    type: "application/vnd.android.package-archive",
  },
  chrome: { file: `Bud-Chrome-${VERSION}.zip`, type: "application/zip" },
  macos: { file: `Bud-Mac-${VERSION}.zip`, type: "application/zip" },
  "macos-filter": {
    file: `Bud-Mac-${VERSION}-filter.zip`,
    type: "application/zip",
  },
} as const;
