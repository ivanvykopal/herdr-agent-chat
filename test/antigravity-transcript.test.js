import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "herdr") {
      return {
        url: "data:text/javascript,export function hc(){} export function exec(){} export function home(){return ''} export function readTextFile(){} export function terminals(){return []} export function agents(){return []}",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { AntigravityTranscript, ingestAntigravityEntry } = await import("../mods/agent-chat/antigravity-transcript.js");

const CID = "54110d64-b2bf-438d-93a3-8abb82115d7e";
const media = (step, dir = `C:/Users/dev/.gemini/antigravity-cli/brain/${CID}`) => ({
  type: "GENERIC",
  step_index: step,
  content: "Created At: 2026-12-10T19:35:00+01:00\nShowing binary file of type image/png",
  tool_call_id: `c${step}`,
  media: [{ mime_type: "image/png", uri: `file:///${dir.replace(/^\//, "")}/.system_generated/logs/media/step_${step}_media_0.png` }],
});
const call = (id, name) => ({ id, name, arguments: { AbsolutePath: `C:/fig/${id}.png` } });

function read(terminal, entries) {
  const t = new AntigravityTranscript(terminal);
  for (const e of entries) ingestAntigravityEntry(t, e);
  return t.blocks(false);
}

test("images tools returned show after the worked section, one row each", () => {
  const blocks = read("t1", [
    { type: "USER_INPUT", content: "look at the figures" },
    { type: "PLANNER_RESPONSE", tool_calls: [call("c13", "view_file"), call("c14", "view_file")] },
    media(13),
    media(14),
    { type: "PLANNER_RESPONSE", content: "Both figures look fine." },
  ]);
  assert.deepEqual(blocks.map((b) => b.type), ["user", "tool_group", "picture", "picture", "assistant"]);
  assert.equal(blocks[1].tools.length, 2);
  assert.equal(blocks[2].path, `C:/Users/dev/.gemini/antigravity-cli/brain/${CID}/.system_generated/logs/media/step_13_media_0.png`);
  assert.equal(blocks[2].text, `agy-${CID}-step_13_media_0.png`);
  assert.equal(blocks[2].machine, undefined);
});

test("pictures of a terminal on another machine keep its POSIX path and machine", () => {
  const blocks = read("rpi5/t1", [
    { type: "PLANNER_RESPONSE", tool_calls: [call("c7", "view_file")] },
    media(7, `/home/pi/.gemini/antigravity-cli/brain/${CID}`),
  ]);
  const pic = blocks.find((b) => b.type === "picture");
  assert.equal(pic.path, `/home/pi/.gemini/antigravity-cli/brain/${CID}/.system_generated/logs/media/step_7_media_0.png`);
  assert.equal(pic.machine, "rpi5");
});

test("media the host cannot draw or that is not a file is skipped", () => {
  const blocks = read("t1", [
    { type: "PLANNER_RESPONSE", tool_calls: [call("c1", "view_file")] },
    { type: "GENERIC", tool_call_id: "c1", content: "x", media: [{ mime_type: "application/pdf", uri: "file:///C:/a.pdf" }, { mime_type: "image/png", uri: "https://example.com/a.png" }] },
  ]);
  assert.equal(blocks.some((b) => b.type === "picture"), false);
});
