import test from "node:test";
import assert from "node:assert/strict";
import { HttpError, jsonBody } from "../apps/server/security.ts";

const encoder = new TextEncoder();
function streamed(chunks: Uint8Array[], length?: string) {
  let delivered = 0,
    cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (delivered === chunks.length) controller.close();
        else controller.enqueue(chunks[delivered++]);
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request("https://bud-test.example/device/pair", {
    method: "POST",
    body,
    duplex: "half",
    headers: {
      "Content-Type": "application/json",
      ...(length === undefined ? {} : { "Content-Length": length }),
    },
  } as RequestInit & { duplex: string });
  return { request, progress: () => ({ delivered, cancelled }) };
}
const isError = (status: number, code: string) => (error: unknown) =>
  error instanceof HttpError && error.status === status && error.code === code;

test("JSON accepts exactly 64 KiB and handles UTF-8 split between chunks", async () => {
  const text = JSON.stringify("a".repeat(65534));
  assert.equal(encoder.encode(text).length, 65536);
  assert.equal(
    await jsonBody(streamed([encoder.encode(text)]).request),
    "a".repeat(65534),
  );
  const utf8 = encoder.encode(JSON.stringify({ name: "study 🌱 数学" }));
  const parsed = await jsonBody(
    streamed([...utf8].map((byte) => new Uint8Array([byte]))).request,
  );
  assert.deepEqual(parsed, { name: "study 🌱 数学" });
});

test("unknown or under-declared length stops reading and cancels oversized requests", async () => {
  for (const length of [undefined, "1"]) {
    const input = streamed(
      [new Uint8Array(32768), new Uint8Array(32769), new Uint8Array(100)],
      length,
    );
    await assert.rejects(
      jsonBody(input.request),
      isError(413, "body_too_large"),
    );
    assert.deepEqual(input.progress(), { delivered: 2, cancelled: true });
  }
});

test("declared oversized request is rejected before pulling its body", async () => {
  const input = streamed([encoder.encode("{}")], "65537");
  await assert.rejects(jsonBody(input.request), isError(413, "body_too_large"));
  assert.deepEqual(input.progress(), { delivered: 0, cancelled: true });
});

test("JSON limit counts UTF-8 bytes rather than JavaScript characters", async () => {
  const text = JSON.stringify("🌱".repeat(18000));
  assert.ok(text.length < 65536);
  assert.ok(encoder.encode(text).length > 65536);
  await assert.rejects(
    jsonBody(streamed([encoder.encode(text)]).request),
    isError(413, "body_too_large"),
  );
});

test("JSON media type and malformed JSON retain useful errors", async () => {
  await assert.rejects(
    jsonBody(
      new Request("https://bud-test.example", { method: "POST", body: "{}" }),
    ),
    isError(415, "json_required"),
  );
  for (const value of ["{broken", ""]) {
    await assert.rejects(
      jsonBody(streamed([encoder.encode(value)]).request),
      isError(400, "invalid_json"),
    );
  }
});

test("the authenticated catalog bound accepts Unicode names and still cancels oversized input", async () => {
  const catalog = {
    apps: Array.from({ length: 400 }, (_, i) => ({
      id: `com.example.app${i}`,
      name: "学".repeat(80),
    })),
  };
  const bytes = encoder.encode(JSON.stringify(catalog));
  assert.ok(bytes.length > 65536 && bytes.length < 262144);
  assert.deepEqual(await jsonBody(streamed([bytes]).request, 262144), catalog);
  const input = streamed([
    new Uint8Array(262144),
    new Uint8Array(1),
    new Uint8Array(100),
  ]);
  await assert.rejects(
    jsonBody(input.request, 262144),
    isError(413, "body_too_large"),
  );
  assert.deepEqual(input.progress(), { delivered: 2, cancelled: true });
});
