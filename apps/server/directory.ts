import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types.ts";
import { hash, HttpError, randomToken } from "./security.ts";

// One global object for what must be found before the account is known:
// which account issued a pairing code, passkey sign-in/sign-up challenges,
// download tickets and abuse limits. It stores no focus data.
export class Directory extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS hits (bucket TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS hits_bucket ON hits (bucket, at);`);
  }
  private prune(now = Date.now()) {
    this.ctx.storage.sql.exec("DELETE FROM entries WHERE expires <= ?", now);
    this.ctx.storage.sql.exec("DELETE FROM hits WHERE at <= ?", now - 86_400_000);
  }
  private put(key: string, value: unknown, ttlMs: number) {
    this.prune();
    this.ctx.storage.sql.exec(
      "INSERT INTO entries (key,value,expires) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires",
      key,
      JSON.stringify(value),
      Date.now() + ttlMs,
    );
  }
  private get<T>(key: string, take = false): T | undefined {
    const row = this.ctx.storage.sql
      .exec<{ value: string }>(
        "SELECT value FROM entries WHERE key = ? AND expires > ?",
        key,
        Date.now(),
      )
      .toArray()[0];
    if (take) this.ctx.storage.sql.exec("DELETE FROM entries WHERE key = ?", key);
    return row ? (JSON.parse(row.value) as T) : undefined;
  }
  // Counts an event and reports whether it stays within max per window.
  allow(bucket: string, max: number, windowMs: number) {
    const now = Date.now();
    const [{ n }] = this.ctx.storage.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM hits WHERE bucket = ? AND at > ?",
        bucket,
        now - windowMs,
      )
      .toArray();
    if (n >= max) return false;
    this.ctx.storage.sql.exec("INSERT INTO hits (bucket,at) VALUES (?,?)", bucket, now);
    return true;
  }
  // Whether a bucket already reached max within the window, without counting.
  exhausted(bucket: string, max: number, windowMs: number) {
    const [{ n }] = this.ctx.storage.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM hits WHERE bucket = ? AND at > ?",
        bucket,
        Date.now() - windowMs,
      )
      .toArray();
    return n >= max;
  }
  registerPairing(codeHash: string, account: string, expiresAt: number) {
    this.put("pair:" + codeHash, account, Math.max(0, expiresAt - Date.now()));
  }
  pairingAccount(codeHash: string) {
    return this.get<string>("pair:" + codeHash) ?? null;
  }
  dropPairing(codeHash: string) {
    this.ctx.storage.sql.exec("DELETE FROM entries WHERE key = ?", "pair:" + codeHash);
  }
  // Passkey ceremonies whose account is unknown (sign-in) or not yet created
  // (sign-up). The binding lives in a short-lived cookie; each works once.
  async beginCeremony(value: {
    purpose: "login" | "signup";
    challenge: string;
    returnPath: string;
    account?: string;
  }) {
    const binding = randomToken();
    this.put("ceremony:" + (await hash(binding)), value, 5 * 60_000);
    return binding;
  }
  async takeCeremony(binding: string, purpose: "login" | "signup") {
    const found = this.get<{
      purpose: string;
      challenge: string;
      returnPath: string;
      account?: string;
    }>("ceremony:" + (await hash(binding)), true);
    if (!found || found.purpose !== purpose)
      throw new HttpError(400, "passkey_expired", "That took too long. Try again.");
    return found;
  }
  // A download ticket lets a device fetch Bud with only its pairing link.
  async issueTicket(account: string) {
    const ticket = randomToken();
    this.put("ticket:" + (await hash(ticket)), account, 10 * 60_000);
    return ticket;
  }
  async ticketAccount(ticket: string) {
    return this.get<string>("ticket:" + (await hash(ticket))) ?? null;
  }
}
