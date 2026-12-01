import assert from "node:assert/strict";
import test from "node:test";
import { antigravityHighlight, composerHits, runSessionCommand, titleSession } from "../mods/agent-chat/session-commands.js";

/** A fake TUI: `screens` maps a state to its text; `on` moves between states. */
function tui({ app, kind, screens, on, titles = {}, choose = () => {} }) {
  let state = "idle";
  let waits = 0;
  const sent = [];
  return {
    sent,
    run: () => runSessionCommand({
      app,
      kind,
      read: async () => screens[state],
      title: async () => titles[state] ?? "",
      keys: async (keys) => {
        sent.push(keys.join(" "));
        state = on[`${state}:${keys.join("")}`] ?? state;
      },
      wait: async () => {
        waits++;
        const next = choose(state, waits);
        if (next) state = next;
      },
      onPicker: () => sent.push("<picker>"),
    }),
  };
}

test("New types /new as keys and confirms it before pressing enter", async () => {
  const t = tui({
    app: "claude-code", kind: "new",
    screens: { idle: "❯ ", typed: "  ❯ /clear (new)   Start a new session\n❯ /new", fresh: "❯ /clear\n❯ " },
    on: { "idle:/new": "typed", "typed:enter": "fresh" },
  });
  assert.deepEqual(await t.run(), { switched: true, name: null });
  assert.deepEqual(t.sent, ["/ n e w", "enter"]);
});

test("a draft in the prompt is left as it was and nothing is submitted", async () => {
  const t = tui({
    app: "claude-code", kind: "new",
    screens: { idle: "❯ hi", typed: "❯ hi/new" },
    on: { "idle:/new": "typed", "typed:backspacebackspacebackspacebackspace": "idle" },
  });
  await assert.rejects(t.run(), /not empty/);
  assert.deepEqual(t.sent, ["/ n e w", "backspace backspace backspace backspace"]);
});

test("an earlier echo of the command does not count as typed", () => {
  assert.equal(composerHits("› /new  start a new chat\n› /new", "/new"), 1);
  assert.equal(composerHits("  ┃  /sessions\n", "/sessions"), 1);
  assert.equal(composerHits('› <hc from="t1">/resume</hc>', "/resume"), 0);
});

for (const [pick, expected] of [["picked", { switched: true, name: "Oi" }], ["cancelled", { switched: false, name: "Old" }]]) {
  test(`Codex resume reports the ${pick} outcome from the title`, async () => {
    const t = tui({
      app: "codex", kind: "resume",
      screens: { idle: "› ", typed: "› /resume", picker: " Resume a previous session", picked: "› Oi", cancelled: "› " },
      titles: { typed: "Old | proj", picker: "Old | proj", picked: "Oi | proj", cancelled: "Old | proj" },
      on: { "idle:/resume": "typed", "typed:enter": "picker" },
      choose: (state, n) => (state === "picker" && n > 6 ? pick : null),
    });
    assert.deepEqual(await t.run(), expected);
    assert.equal(t.sent.at(-1), "<picker>");
  });
}

test("Codex new waits for the worktree question, and Esc there keeps the session", async () => {
  for (const [end, switched] of [["fresh", true], ["idle", false]]) {
    const t = tui({
      app: "codex", kind: "new",
      screens: { idle: "› ", typed: "› /new", asked: "Where should the new conversation run?", fresh: "› " },
      titles: { idle: "Old | proj", fresh: "proj" },
      on: { "idle:/new": "typed", "typed:enter": "asked" },
      choose: (state, n) => (state === "asked" && n > 5 ? end : null),
    });
    assert.equal((await t.run()).switched, switched);
  }
});

test("Antigravity's highlighted conversation is read from its picker", () => {
  const screen = (row) => `> old prompt\n  Conversations\n  Type to search\n${row}\n  Other\n`;
  assert.equal(antigravityHighlight(screen("> Monaco Editor Integration      2h ago")), "Monaco Editor Integration");
  assert.equal(antigravityHighlight(screen("> [CURRENT] Same one")), null);
});

test("titleSession drops the program and folder parts", () => {
  assert.equal(titleSession("opencode", "OC | Max clarification"), "Max clarification");
  assert.equal(titleSession("opencode", "OpenCode"), "");
  assert.equal(titleSession("codex", "Fix a | b | proj"), "Fix a | b");
  assert.equal(titleSession("codex", "proj"), "");
});
