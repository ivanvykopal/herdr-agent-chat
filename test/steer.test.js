import assert from "node:assert/strict";
import test from "node:test";
import { antigravitySendNowKey, openCodeQueuedId, promoteQueuedMessage } from "../mods/agent-chat/steer.js";

const rule = "─".repeat(60);
/** An Antigravity screen with the given rows above and inside its composer. */
const agy = (queue, draft = "") =>
  ["● Ran (sleep 12)", rule, "> Do it", "● Running (sleep 12)", "⣻  Running command... 6s", ...queue, rule, `> ${draft}`.trimEnd(), rule, "  Press up to edit queued messages"].join("\n");
const hint = "(alt+m to send immediately)";

test("Antigravity's queued row names the send-now key, truncated or wrapped", () => {
  assert.equal(antigravitySendNowKey(agy([`▸ BANANA ${hint}`])), "alt+m");
  assert.equal(antigravitySendNowKey(agy(["▸ lorem ipsum... (alt+m to", "  send immediately)"])), "alt+m");
  assert.equal(antigravitySendNowKey(agy([`▸ BANANA (ctrl+shift+s to send immediately)`])), "ctrl+shift+s");
});

test("no key when nothing is queued, it is already sending, or a draft is typed", () => {
  assert.equal(antigravitySendNowKey(agy([])), null);
  assert.equal(antigravitySendNowKey(agy(["▸ BANANA", "  ⎿  Sending to agent..."])), null);
  assert.equal(antigravitySendNowKey(agy([`▸ BANANA ${hint}`], "half a draft")), null);
  assert.equal(antigravitySendNowKey(agy([`  The hint reads ${hint}`])), null);
  assert.equal(antigravitySendNowKey(""), null);
});

const user = (id, delivery, text) => ({ id, type: "user", delivery, payload: { text } });

test("OpenCode promotes only the newest queued copy of this message", () => {
  const json = JSON.stringify({ data: [user("a", "queue", "hi"), user("b", "queue", "hi  there"), user("c", "queue", "hi"), user("d", "steer", "hi")] });
  assert.equal(openCodeQueuedId(json, "hi"), "c");
  assert.equal(openCodeQueuedId(json, "hi there"), "b");
  assert.equal(openCodeQueuedId(json, "other"), null);
});

/** Runs a promotion and records what it pressed and called. */
async function run(opts, screens = []) {
  const pressed = [];
  const calls = [];
  const promoted = await promoteQueuedMessage({
    text: "hi",
    read: async () => (screens.length > 1 ? screens.shift() : screens[0]),
    press: async (key) => pressed.push(key),
    api: async (args) => (calls.push(args), JSON.stringify({ data: [user("m1", "queue", "hi")] })),
    wait: async () => {},
    ...opts,
  });
  return { promoted, pressed, calls };
}

test("Antigravity is pressed once, when the queued row appears", async () => {
  const r = await run({ app: "antigravity" }, [agy([]), agy([`▸ hi ${hint}`])]);
  assert.deepEqual([r.promoted, r.pressed], [true, ["alt+m"]]);
});

test("a harness that already steers is never sent a key", async () => {
  assert.deepEqual((await run({ app: "antigravity" }, [agy([])])).pressed, []);
  for (const app of ["claude-code", "codex", null]) {
    const r = await run({ app }, [agy([`▸ hi ${hint}`])]);
    assert.deepEqual([r.promoted, r.pressed, r.calls], [false, [], []]);
  }
});

test("OpenCode's queued item is switched to steer through the API", async () => {
  const r = await run({ app: "opencode", session: "ses_1" });
  assert.equal(r.promoted, true);
  assert.deepEqual(r.calls[1], ["--data", '{"delivery":"steer"}', "PATCH", "/api/session/ses_1/inbox/m1"]);
  assert.deepEqual((await run({ app: "opencode", session: null })).calls, []);
});
