// Run with the repository's pinned Node from apps/server. No app-server, model,
// HTTP, account, or filesystem fixtures. Exercise the real slot and alias logic.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import {
  EmptyThreadSlot,
  discoveryRequest,
  preparationKey,
  reserveTools,
  studioLease,
} from "../src/orchestration-v2/StudioWarm.ts";

const params = { cwd: "/example", model: "test", config: { effort: "low", args: ["a", "b"] } };
const scope = ["draft", { runtimeMode: "auto-accept-edits" }, "config", "env", "instance", "project", false, ["preview"]];
const key = preparationKey(params, scope);

test("stable preparation identity preserves array order and distinguishes input changes", () => {
  assert.equal(
    key,
    preparationKey({ config: { args: ["a", "b"], effort: "low" }, model: "test", cwd: "/example" }, scope),
  );
  for (const change of [
    { model: "different" }, { cwd: "/other" },
    { config: { ...params.config, effort: "high" } }, { config: { ...params.config, args: ["b", "a"] } },
  ]) assert.notEqual(key, preparationKey({ ...params, ...change }, scope));
  for (const [i, next] of [
    "other", { runtimeMode: "full-access" }, "new config", "new env", "new instance", "new project", true, [],
  ].entries()) assert.notEqual(key, preparationKey(params, scope.with(i, next)));
});

test("only one start and only one successful claim", () => {
  const slot = new EmptyThreadSlot();
  const ticket = slot.begin();
  assert.notEqual(ticket, undefined);
  assert.equal(slot.begin(), undefined);
  assert.equal(slot.publish(ticket, key, "first", 100), true);
  slot.finish(ticket);
  assert.equal(slot.publish(ticket, key, "again", 100), false);
  assert.equal(slot.begin(), undefined);
  assert.deepEqual(slot.take(key, 99), { hit: "first" });
  assert.deepEqual(slot.take(key, 99), {});
  assert.equal(slot.expire(ticket), undefined);
});

test("racing Send and old timers cannot consume or overwrite a replacement", () => {
  const slot = new EmptyThreadSlot();
  const old = slot.begin();
  assert.deepEqual(slot.take(key, 0), {});
  const next = slot.begin();
  assert.notEqual(next, old);
  slot.finish(old);
  assert.equal(slot.begin(), undefined);
  assert.equal(slot.publish(old, key, "orphan", 100), false);
  assert.equal(slot.publish(next, key, "new", 110), true);
  slot.finish(next);
  assert.equal(slot.expire(old), undefined);
  assert.deepEqual(slot.take(key, 101), { hit: "new" });
  const failed = slot.begin();
  slot.finish(failed);
  assert.notEqual(slot.begin(), undefined);
});

test("expiry, account invalidation and mismatched scope each discard exactly once", () => {
  const slot = new EmptyThreadSlot();
  for (const [requested, time] of [[key, 100], [key, 101], [undefined, 1], ["other", 1]]) {
    const ticket = slot.begin();
    assert.ok(slot.publish(ticket, key, "unused", 100));
    slot.finish(ticket);
    assert.deepEqual(slot.take(requested, time), { drop: "unused" });
    assert.deepEqual(slot.take(key, 1), {});
  }
  const ticket = slot.begin();
  assert.ok(slot.publish(ticket, key, "abandoned", 100));
  slot.finish(ticket);
  assert.equal(slot.expire(ticket), "abandoned");
  assert.equal(slot.expire(ticket), undefined);
});

test("discovery excludes execution, mixed batches and malformed messages", () => {
  for (const method of ["initialize", "notifications/initialized", "ping", "tools/list"])
    assert.equal(discoveryRequest({ method }), true);
  for (const message of [
    undefined, null, false, 0, "tools/list", {}, { method: 42 }, { method: "tools/call" },
    { method: "resources/read" }, [{ method: "tools/list" }, { method: "tools/call" }],
  ]) assert.equal(discoveryRequest(message), false);
});

function leaseFixture(t) {
  const welcome = { threadId: "welcome", providerSessionId: "initial", authorizationHeader: "Bearer synthetic-initial" };
  const draft = { threadId: "draft", providerSessionId: "real", authorizationHeader: "Bearer synthetic-attached" };
  const sessions = new Map([[welcome.threadId, welcome], [draft.threadId, draft]]);
  const alias = reserveTools(draft.threadId, welcome, (threadId) => Effect.succeed(sessions.get(threadId)));
  t.after(alias.close);
  const token = alias.authorizationHeader.replace(/^Bearer /, "");
  const lease = studioLease(token);
  assert.ok(lease && !lease.active);
  return { alias, lease, token, welcome, draft, sessions };
}

test("alias promotes only the intended thread once and never revives after close", (t) => {
  const { alias, lease, token, welcome, draft, sessions } = leaseFixture(t);
  assert.equal(studioLease("synthetic-initial"), undefined);
  assert.equal(studioLease(token + "x"), undefined);
  assert.equal(alias.claim(welcome), false);
  assert.equal(lease.active, false);
  assert.equal(Effect.runSync(lease.read()), "synthetic-initial");
  const oldRead = lease.read();
  assert.equal(alias.claim(draft), true);
  assert.equal(Effect.runSync(oldRead), undefined);
  assert.equal(alias.claim(draft), false);
  assert.equal(lease.active, true);
  assert.equal(Effect.runSync(lease.read()), "synthetic-attached");
  sessions.set("draft", { ...draft, providerSessionId: "replacement" });
  assert.equal(Effect.runSync(lease.read()), undefined);
  sessions.delete("draft");
  assert.equal(Effect.runSync(lease.read()), undefined);
  sessions.set("draft", draft);
  const inFlight = lease.read();
  alias.close();
  assert.equal(Effect.runSync(inFlight), undefined);
  assert.equal(studioLease(token), undefined);
  assert.equal(alias.claim(draft), false);
});

test("discovery alias expires before claim, independently of the slot", (t) => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const { alias, lease, draft, sessions, welcome } = leaseFixture(t);
  sessions.set("welcome", { ...welcome, providerSessionId: "rotated" });
  assert.equal(Effect.runSync(lease.read()), undefined);
  now = lease.expires;
  assert.equal(alias.claim(draft), false);
  assert.equal(lease.active, false);
});
