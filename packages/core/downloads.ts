// Only these same-origin destinations may survive an owner sign-in.
export const DOWNLOAD_IDS = [
  "android",
  "macos-filter",
  "macos",
  "chrome",
] as const;
export type DownloadId = (typeof DOWNLOAD_IDS)[number];
export function downloadId(value: unknown): DownloadId | undefined {
  return DOWNLOAD_IDS.find((id) => id === value);
}
export function downloadReturn(id: DownloadId, start = false) {
  return "/download?app=" + id + (start ? "&start=1" : "");
}
export function safeSignInReturn(next: unknown): string {
  return typeof next === "string" &&
    (next === "/" ||
      next === "/download" ||
      next.startsWith("/authorize?") ||
      /^\/download\?app=(android|macos-filter|macos|chrome)(?:&start=1)?$/.test(
        next,
      ))
    ? next
    : "/";
}
