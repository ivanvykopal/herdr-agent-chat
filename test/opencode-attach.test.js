import { test } from "node:test";
import assert from "node:assert/strict";
import { attachBlocker, attachOpenCodeSession, openCodeArgvSession, openCodeModelRef } from "../mods/agent-chat/opencode-attach.js";

const HOME = "Ask anything… \"Fix broken tests\"\nBuild · GLM-5.3 OpenCode Go";
const fresh = (over = {}) => ({
  state: "live", pid: 1, turn: 0, title: "OpenCode", status: { app: "opencode", state: "idle" },
  foreground: { argv: ["opencode", "--auto"], cwd: "/p", pid: 2 }, ...over,
});
const model = { modelID: "glm", providerID: "go" };

/** A fake terminal: opencode → shell on stop → opencode --session on run. */
function rig({ screens = [HOME], created = { data: { id: "ses_new" } } } = {}) {
  const log = [];
  let info = fresh();
  let reads = 0;
  return {
    log,
    io: {
      model, variant: null, wait: async () => {},
      get: async () => info,
      read: async () => screens[Math.min(reads++, screens.length - 1)],
      api: async (method, path, body) => { log.push([method, path, body]); return created; },
      stop: async (pid) => { log.push(["stop", pid]); info = fresh({ foreground: { argv: ["/bin/zsh", "-li"], pid: 1 } }); },
      run: async (line) => { log.push(["run", line]); info = fresh({ foreground: { argv: line.split(" "), pid: 3 } }); },
    },
  };
}

test("creates the session with the model, then reopens the TUI on it", async () => {
  const { io, log } = rig();
  assert.equal(await attachOpenCodeSession(io), "ses_new");
  assert.deepEqual(log, [
    ["POST", "/api/session", { model: { id: "glm", providerID: "go", variant: "default" }, location: { directory: "/p" } }],
    ["stop", 2],
    ["run", "opencode --auto --session ses_new"],
  ]);
});

test("a draft typed while the session is created keeps the TUI and drops the session", async () => {
  const { io, log } = rig({ screens: [HOME, "half a prompt"] });
  await assert.rejects(attachOpenCodeSession(io), /clear the text/);
  assert.deepEqual(log.map((l) => l[0]), ["POST", "DELETE"]);
});

test("a failed create never stops the TUI", async () => {
  const { io, log } = rig({ created: null });
  await assert.rejects(attachOpenCodeSession(io), /did not create/);
  assert.deepEqual(log.map((l) => l[0]), ["POST"]);
});

test("a TUI with anything to lose is refused", () => {
  assert.equal(attachBlocker(fresh(), HOME), null);
  for (const over of [
    { turn: 1 }, { records: { ses_a: {} } }, { title: "OC | Greeting" }, { status: { state: "working" } },
    { pid: 2 }, { foreground: { argv: ["zsh"], pid: 2 } },
    { foreground: { argv: ["opencode", "--prompt", "x"], pid: 2 } },
    { foreground: { argv: ["opencode", "--session", "ses_a"], pid: 2 } },
  ]) assert.ok(attachBlocker(fresh(over), HOME), JSON.stringify(over));
  assert.ok(attachBlocker(fresh(), "my unsent draft"));
});

test("session id comes only from an OpenCode argv", () => {
  assert.equal(openCodeArgvSession(["/opt/bin/opencode", "-s", "ses_a1"]), "ses_a1");
  assert.equal(openCodeArgvSession(["opencode", "--session=ses_a1"]), "ses_a1");
  assert.equal(openCodeArgvSession(["opencode"]), null);
  assert.equal(openCodeArgvSession(["echo", "--session", "ses_a1"]), null);
  assert.equal(openCodeArgvSession(null), null);
});

test("an effort is kept, no effort is an explicit default", () => {
  assert.equal(openCodeModelRef(model, "max").variant, "max");
  assert.equal(openCodeModelRef(model, null).variant, "default");
});
