import assert from "node:assert/strict";
import test from "node:test";
import { deliverMessage, imagesIn, nextImageNumber, removeImageMarker, screenImageCount, splitMessage } from "../mods/agent-chat/composer-images.js";

const images = new Map([[1, {}], [2, {}]]);

/** A prompt that attaches pasted image paths, unless told not to. */
function agent(text, attaches = true) {
  const log = [];
  let screen = "";
  return {
    log,
    run: () => deliverMessage({
      text, images,
      put: async (n) => `/tmp/${n}.png`,
      paste: async (s) => { log.push(s); if (attaches && s.startsWith("/tmp/")) screen += "[Image #1]"; },
      read: async () => screen,
      keys: async (k) => { log.push(k); },
      wait: async () => {},
    }),
  };
}

test("only markers still in the text are attached, once, in place", async () => {
  assert.deepEqual(imagesIn("a [Image #2] [Image #2] [Image #9]", images), [2]);
  assert.deepEqual(splitMessage("a [Image #2] b [Image #2]", images), [{ text: "a " }, { image: 2 }, { text: " b " }]);
  const a = agent("see [Image #2] ok");
  await a.run();
  assert.deepEqual(a.log, ["see ", "/tmp/2.png", " ok", ["enter"]]);
});

test("removing an image removes its marker and frees its number", () => {
  assert.equal(removeImageMarker("a [Image #1] b [Image #11]", 1), "a b [Image #11]");
  assert.equal(nextImageNumber(new Map([[1, {}], [3, {}]])), 2);
});

test("an image that does not attach is never submitted and is taken back", async () => {
  const a = agent("x [Image #1]", false);
  await assert.rejects(a.run(), /did not attach/);
  assert.deepEqual(a.log.at(-1), Array("x /tmp/1.png".length).fill("backspace"));
});

test("Antigravity's leftover media is dropped with Esc only when idle", async () => {
  for (const idle of [true, false]) {
    const log = [];
    const run = deliverMessage({
      text: "[Image #1]", images, put: async () => "/tmp/1.png", paste: async () => {},
      read: async () => "▸ 📎 1 media attached", keys: async (k) => { log.push(k[0]); }, wait: async () => {}, idle: () => idle,
    });
    await assert.rejects(run, idle ? /nothing was sent$/ : /Remove the attached media/);
    assert.equal(log.includes("esc"), idle);
  }
});

test("text cannot end the paste early", async () => {
  const a = agent("a\x1b[201~\r\nb [Image #1]");
  await a.run();
  assert.equal(a.log[0], "a[201~\nb ");
});

test("every harness's attachment mark is recognised", () => {
  assert.equal(screenImageCount("[Image #1] [Image 2]\n▸ 📎 2 media attached"), 4);
});
