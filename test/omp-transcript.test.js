import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "herdr") {
      return { url: "data:text/javascript,export function hc(){} export function exec(){} export function home(){return ''} export function terminals(){return []} export function agents(){return []}", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { OmpTranscript, ompSessionDirName, ompTitleKey, ompModelLabel, pickOmpSession, parseOmpCandidates } = await import("../mods/agent-chat/omp-transcript.js");

const entry = (type, extra = {}, n = 0) => ({
  type,
  id: `e${n}`,
  timestamp: new Date(Date.UTC(2026, 11, 1, 6, 0, n)).toISOString(),
  ...extra,
});

const user = (text, n) => entry("message", { message: { role: "user", content: [{ type: "text", text }], attribution: "user" } }, n);
const assistant = (content, n, extra = {}) =>
  entry("message", { message: { role: "assistant", content, provider: "anthropic", model: "claude-sonnet-5-5", stopReason: "stop", ...extra } }, n);
const call = (id, name, args, intent) => ({ type: "toolCall", id, name, arguments: args, ...(intent ? { intent } : {}) });
const result = (id, name, text, n, isError = false) =>
  entry("message", { message: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError } }, n);

function read(entries, working = false) {
  const transcript = new OmpTranscript("t1");
  for (const e of entries) transcript.ingestLine(JSON.stringify(e));
  return { transcript, blocks: transcript.blocks(working) };
}

test("session folder is omp's encoding of the cwd", () => {
  const home = "C:\\Users\\dev";
  assert.equal(ompSessionDirName("C:\\Users\\dev\\Desktop\\Projects", home), "-Desktop-Projects");
  assert.equal(ompSessionDirName("C:\\Users\\dev\\Desktop\\Projects\\", home), "-Desktop-Projects");
  assert.equal(ompSessionDirName("C:\\tmp", home), "--C--tmp--");
  assert.equal(ompSessionDirName("/home/dev/work/app", "/home/dev"), "-work-app");
  assert.equal(ompSessionDirName("/srv/app", "/home/dev"), "--srv-app--");
  assert.equal(ompSessionDirName("C:\\Users\\dev\\AppData\\Local\\Temp\\job.1", home), "-tmp-job.1");
  assert.equal(ompSessionDirName("C:\\Users\\dev", home), null);
  assert.equal(ompSessionDirName("", home), null);
});

test("terminal title drops the π prefix and spinner", () => {
  assert.equal(ompTitleKey("π ⠆ 💬 HERDR: Install mod"), "💬 HERDR: Install mod");
  assert.equal(ompTitleKey("π 💬 HERDR: Install mod"), "💬 HERDR: Install mod");
  assert.equal(ompTitleKey("💬 HERDR: Install mod"), "💬 HERDR: Install mod");
});

test("title match beats recency; without one the newest file wins", () => {
  const files = [
    { path: "old.jsonl", mtime: 100, title: "💬 A: first" },
    { path: "new.jsonl", mtime: 900, title: "💬 B: second" },
  ];
  assert.equal(pickOmpSession(files, "π ⠙ 💬 A: first"), "old.jsonl");
  assert.equal(pickOmpSession(files, "π - Projects"), "new.jsonl");
  assert.equal(pickOmpSession([], "π"), null);
});

test("candidates pair each file with its age and session title", () => {
  const paths = ["C:/h/-P/a.jsonl", "C:/h/-P/b.jsonl"];
  const stdout = [
    "1796107500",
    "1796107600",
    "---",
    JSON.stringify({ type: "title", title: "💬 A: first", pad: "  " }),
    JSON.stringify({ type: "session", id: "x" }),
  ].join("\n");
  assert.deepEqual(parseOmpCandidates(stdout, paths), [
    { path: paths[0], mtime: 1796107500, title: "💬 A: first" },
    { path: paths[1], mtime: 1796107600, title: null },
  ]);
  // A file that vanished mid-scan misaligns the rows; nothing is guessed.
  assert.deepEqual(parseOmpCandidates("1796107500\n---\n{}", paths), []);
});

test("model ids read as names", () => {
  assert.equal(ompModelLabel("anthropic/claude-sonnet-5-5"), "Claude Sonnet 5.5");
  assert.equal(ompModelLabel("openai/gpt-5.4-mini"), "GPT 5.4 Mini");
  assert.equal(ompModelLabel(null), null);
});

test("a turn folds tools into one worked section, with replies outside it", () => {
  const { blocks, transcript } = read([
    entry("model_change", { parentId: null, model: "anthropic/claude-opus-5-5" }, 0),
    user("Install the mod", 1),
    assistant([{ type: "thinking", thinking: "Plan the steps" }, call("c1", "read", { path: "README.md", i: "Reading README" }, "Reading README")], 2, { stopReason: "toolUse" }),
    result("c1", "read", "# Title", 3),
    assistant([call("c2", "bash", { command: "npm test", i: "Running tests" }, "Running tests")], 4, { stopReason: "toolUse" }),
    result("c2", "bash", "exit 1", 8, true),
    assistant([{ type: "text", text: "Tests fail." }], 9),
  ]);
  assert.deepEqual(blocks.map((b) => b.type), ["user", "tool_group", "assistant"]);
  const group = blocks[1];
  assert.deepEqual(group.tools.map((t) => [t.title, t.status, t.action, t.detail]), [
    ["read · Reading README", "done", "read", "# Title"],
    ["bash · Running tests", "error", "command", "exit 1"],
  ]);
  assert.equal(group.thoughts.length, 1);
  assert.equal(group.hasFailure, true);
  assert.equal(group.durationMs, 9000 - 1000);
  assert.equal(blocks[2].text, "Tests fail.");
  // The session's first model is not announced; the reply's model is the current one.
  assert.equal(transcript.model, "anthropic/claude-sonnet-5-5");
});

test("a call without a result is running only while the agent works", () => {
  const entries = [user("go", 1), assistant([call("c1", "bash", { command: "sleep 9" })], 2, { stopReason: "toolUse" })];
  assert.equal(read(entries, true).blocks[1].status, "running");
  assert.equal(read(entries, false).blocks[1].status, "done");
});

test("edits name the files they touch", () => {
  const { blocks } = read([
    user("fix", 1),
    assistant([call("c1", "edit", { input: "[src/a.js#1A2B]\nPUT 1:\n+x\n[docs/b.md#3C4D]\nCUT 2" }, "Fixing a and b")], 2, { stopReason: "toolUse" }),
    result("c1", "edit", "ok", 3),
    assistant([call("c2", "write", { path: "src/c.js", content: "x" })], 4, { stopReason: "toolUse" }),
    result("c2", "write", "ok", 5),
  ]);
  assert.deepEqual(blocks[1].changedFiles.sort(), ["docs/b.md", "src/a.js", "src/c.js"]);
});

test("interruptions and failed requests become notices", () => {
  const { blocks } = read([
    user("go", 1),
    assistant([{ type: "text", text: "Working" }], 2, { stopReason: "aborted" }),
    user("again", 3),
    assistant([], 4, { stopReason: "error" }),
  ]);
  assert.deepEqual(blocks.map((b) => [b.type, b.tone || null]), [
    ["user", null], ["assistant", null], ["notice", "info"], ["user", null], ["notice", "error"],
  ]);
  assert.equal(blocks[2].text, "Interrupted");
});

test("harness text and developer rows stay out of the feed; images are counted", () => {
  const { blocks } = read([
    entry("message", { message: { role: "developer", content: [{ type: "text", text: "<system-reminder>rule</system-reminder>" }] } }, 0),
    entry("message", { message: { role: "user", content: [{ type: "text", text: "<system-reminder>hidden</system-reminder>" }] } }, 1),
    entry("message", { message: { role: "user", content: [{ type: "text", text: "Look at [Image #1]" }, { type: "image", data: "x" }] } }, 2),
    entry("custom_message", { customType: "mid-run-todo-nudge", display: false, content: "nudge" }, 3),
    entry("custom_message", { customType: "skill-prompt", display: true, content: '[IMPORTANT: User invoked the "declauding" skill; follow it.]' }, 4),
  ]);
  assert.deepEqual(blocks.map((b) => b.text), ["Look at [Image #1]\n\n🖼 1 image", "Skill: declauding"]);
});

test("later switches are announced, the first model and effort are not", () => {
  const { blocks, transcript } = read([
    entry("model_change", { parentId: null, model: "anthropic/claude-opus-5-5" }, 0),
    entry("thinking_level_change", { thinkingLevel: "medium" }, 1),
    user("hi", 2),
    entry("thinking_level_change", { thinkingLevel: "high" }, 3),
    entry("model_change", { parentId: "e3", model: "openai/gpt-5.4" }, 4),
  ]);
  assert.deepEqual(blocks.filter((b) => b.type === "notice").map((b) => b.text), ["Effort set to high", "Model set to GPT 5.4"]);
  assert.equal(transcript.effort, "high");
});

test("a malformed line is skipped and the rest still reads", () => {
  const transcript = new OmpTranscript("t1");
  transcript.ingestLine("{not json");
  transcript.ingestLine("");
  transcript.ingestLine(JSON.stringify(user("still here", 1)));
  assert.equal(transcript.blocks(false)[0].text, "still here");
});

test("an image a tool returned becomes a picture row after the worked section", () => {
  const hash = "a".repeat(64);
  const shot = entry(
    "message",
    {
      message: {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "eval",
        content: [
          { type: "text", text: "plotted" },
          { type: "image", data: `blob:sha256:${hash}`, mimeType: "image/png" },
          { type: "image", data: "blob:sha256:short", mimeType: "image/png" },
          { type: "image", data: `blob:sha256:${hash}`, mimeType: "image/bmp" },
        ],
      },
    },
    3
  );
  const { blocks } = read([user("plot it", 1), assistant([call("c1", "eval", { code: "plot()" })], 2), shot, assistant([{ type: "text", text: "Done" }], 4)]);
  assert.deepEqual(blocks.map((b) => b.type), ["user", "tool_group", "picture", "assistant"]);
  assert.equal(blocks[2].text, `omp-${hash}.png`);
  assert.equal(blocks[2].path, `~/.omp/agent/blobs/${hash}`);
});

test("pictures of a terminal on another machine carry its name so they can be fetched", () => {
  const transcript = new OmpTranscript("rpi5/t1");
  const hash = "b".repeat(64);
  for (const e of [user("x", 1), assistant([call("c1", "eval", {})], 2)]) transcript.ingestLine(JSON.stringify(e));
  transcript.ingestLine(JSON.stringify(entry("message", { message: { role: "toolResult", toolCallId: "c1", content: [{ type: "image", data: `blob:sha256:${hash}`, mimeType: "image/png" }] } }, 3)));
  const pic = transcript.blocks(false).find((b) => b.type === "picture");
  assert.equal(pic.text, `omp-${hash}.png`);
  assert.equal(pic.machine, "rpi5");
});
