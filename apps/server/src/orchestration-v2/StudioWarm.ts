import { createHash, randomBytes } from "node:crypto";
import * as Effect from "effect/Effect";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import type { ThreadId } from "@t3tools/contracts";

// An unsubmitted composer has an ID but no provider authority. Its private
// session can negotiate the tool catalogue only. Promotion happens through
// normal provider attachment after the app thread has actually been created.
type Grant = Pick<McpProviderSessionConfig, "threadId" | "providerSessionId">;
type Lease = {
  active: boolean;
  expires: number;
  read: () => Effect.Effect<string | undefined>;
};
const leases = new Map<string, Lease>();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function studioLease(token: string) {
  return token.startsWith("studio-prep-") ? leases.get(digest(token)) : undefined;
}
// No real draft credential is minted. The alias can only list tools until
// the real, attached runtime claims it. Resolve the live grant on every use.
export function reserveTools(
  threadId: ThreadId,
  initial: Grant,
  read: (id: ThreadId) => Effect.Effect<McpProviderSessionConfig | undefined>,
) {
  const token = "studio-prep-" + randomBytes(32).toString("hex");
  const key = digest(token);
  let source = initial.threadId;
  let id = initial.providerSessionId;
  const lease: Lease = {
    active: false,
    expires: performance.now() + 150_000,
    read: () => {
      const current = id;
      return read(source).pipe(Effect.map((session) =>
        leases.get(key) === lease && id === current && session?.providerSessionId === current
          ? session.authorizationHeader.replace(/^Bearer\s+/i, "") : undefined));
    },
  };
  leases.set(key, lease);
  return {
    authorizationHeader: "Bearer " + token,
    close: () => { leases.delete(key); },
    claim(session: Grant) {
      if (session.threadId !== threadId || lease.active || leases.get(key) !== lease ||
          performance.now() >= lease.expires) return false;
      source = threadId;
      id = session.providerSessionId;
      lease.active = true;
      lease.expires = Infinity;
      return true;
    },
  };
}
const discovery = new Set(["initialize", "notifications/initialized", "ping", "tools/list"]);
export const discoveryRequest = (message: unknown) =>
  !!message && typeof message === "object" && !Array.isArray(message) &&
  "method" in message && typeof message.method === "string" && discovery.has(message.method);

// One speculative native conversation per running Codex instance. Only a
// completed start can be borrowed. A Send racing setup never waits for it.
// JSON objects can arrive in a different key order after a second native
// config/read. Preserve array order, which can change the meaning of a rule.
export function preparationKey(params: unknown, policy: unknown) {
  return digest(JSON.stringify([params, policy], (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value));
}

export class EmptyThreadSlot<T> {
  private ticket = 0;
  private starting = false;
  private ready: { key: string; result: T; until: number } | undefined;

  begin() {
    if (this.ready || this.starting) return;
    this.starting = true;
    return ++this.ticket;
  }
  finish(ticket: number) {
    if (ticket === this.ticket) this.starting = false;
  }
  removeIf(matches: (result: T) => boolean) {
    if (this.ready && matches(this.ready.result)) this.take(undefined, 0);
  }
  publish(ticket: number, key: string, result: T, until: number) {
    if (ticket !== this.ticket || this.ready) return false;
    this.ready = { key, result, until };
    return true;
  }
  take(key: string | undefined, now: number) {
    this.starting = false;
    this.ticket++;
    const value = this.ready;
    this.ready = undefined;
    if (!value) return {};
    return value.key === key && now < value.until
      ? { hit: value.result }
      : { drop: value.result };
  }
  expire(ticket: number) {
    if (this.ticket === ticket) return this.take(undefined, 0).drop;
  }
}
