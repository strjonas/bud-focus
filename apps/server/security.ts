export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export function randomToken(): string {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
export async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
export function cookie(request: Request, name: string): string | undefined {
  return request.headers
    .get("Cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + "="))
    ?.slice(name.length + 1);
}
export function setCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}
export function checkOrigin(request: Request, origin: string) {
  if (request.headers.get("Origin") !== origin)
    throw new HttpError(
      403,
      "origin_rejected",
      "Open this action from the Bud dashboard.",
    );
}
export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}
// Worker RPC preserves error fields, but does not preserve custom prototypes.
export function errorResponse(error: unknown) {
  const value = error as {
    name?: string;
    status?: number;
    code?: string;
    message?: string;
  };
  if (
    value?.name === "HttpError" &&
    Number.isInteger(value.status) &&
    value.status! >= 400 &&
    value.status! <= 599 &&
    typeof value.code === "string"
  )
    return {
      status: value.status!,
      code: value.code,
      message: value.message || "Request failed",
    };
  if (value?.name === "PolicyError" && typeof value.code === "string")
    return {
      status: 400,
      code: value.code,
      message: value.message || "Invalid schedule",
    };
  if (value?.name === "ZodError")
    return {
      status: 400,
      code: "invalid_input",
      message: "Check the supplied fields and try again.",
    };
  return {
    status: 500,
    code: "internal_error",
    message: "Bud could not complete this request.",
  };
}
export function headers() {
  return new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
}
export async function jsonBody(
  request: Request,
  limit = 65536,
): Promise<unknown> {
  if (!request.headers.get("Content-Type")?.startsWith("application/json"))
    throw new HttpError(415, "json_required", "Use a JSON body.");
  // Bound bytes while reading. request.text() would buffer an anonymous
  // pairing request of any size before applying the application limit.
  const length = request.headers.get("Content-Length");
  if (length && /^\d+$/.test(length) && Number(length) > limit) {
    await request.body?.cancel().catch(() => {});
    throw new HttpError(413, "body_too_large", "Request is too large.");
  }
  let value = "",
    bytes = 0;
  if (request.body) {
    const reader = request.body.getReader(),
      decoder = new TextDecoder();
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > limit) {
          await reader.cancel().catch(() => {});
          throw new HttpError(413, "body_too_large", "Request is too large.");
        }
        value += decoder.decode(chunk.value, { stream: true });
      }
      value += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new HttpError(400, "invalid_json", "Use valid JSON.");
  }
}
