// Herdr's `fs/promises` is a small subset of Node's. A missing function only
// fails at runtime, inside a poll that swallows errors, so the chat stays on
// "Loading conversation…". Node cannot notice that; this checks the source.
// Only the OpenCode reader: the others call `stat`/`access` inside a catch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const HOST_FS = new Set(["exists", "mkdir", "readFile", "readdir", "rmdir", "unlink", "writeFile"]);

test("the OpenCode reader only calls fs functions Herdr provides", () => {
  const source = readFileSync(new URL("../mods/agent-chat/opencode-transcript.js", import.meta.url), "utf8");
  const calls = [...source.matchAll(/\bfs\.(\w+)\s*\(/g)].map((match) => match[1]);
  assert.ok(calls.length > 0);
  assert.deepEqual(calls.filter((name) => !HOST_FS.has(name)), []);
});
