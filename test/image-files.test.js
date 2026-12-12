import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { decodeBase64, fileUriPath, fitImage, imageExtension, imageSize } from "../mods/agent-chat/image-files.js";

const bytes = (hex) => Uint8Array.from(Buffer.from(hex, "hex"));

test("PNG size comes from IHDR", () => {
  const png = bytes("89504e470d0a1a0a0000000d49484452" + "00000620" + "000002cf" + "0000000000000000");
  assert.deepEqual(imageSize(png), { width: 1568, height: 719 });
});

test("lossy, lossless and extended WebP headers", () => {
  const riff = (chunk, body) => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.from(chunk), Buffer.alloc(4), body]);
  const vp8 = Buffer.alloc(18);
  vp8.writeUInt16LE(640, 6);
  vp8.writeUInt16LE(480, 8);
  assert.deepEqual(imageSize(new Uint8Array(riff("VP8 ", vp8))), { width: 640, height: 480 });
  const vp8l = Buffer.alloc(18);
  vp8l.writeUInt32LE(((300 - 1) & 0x3fff) | (((200 - 1) & 0x3fff) << 14), 1);
  assert.deepEqual(imageSize(new Uint8Array(riff("VP8L", vp8l))), { width: 300, height: 200 });
  const vp8x = Buffer.alloc(18);
  vp8x.writeUIntLE(1365 - 1, 4, 3);
  vp8x.writeUIntLE(768 - 1, 7, 3);
  assert.deepEqual(imageSize(new Uint8Array(riff("VP8X", vp8x))), { width: 1365, height: 768 });
});

test("JPEG size skips segments to the frame header", () => {
  const jpeg = Buffer.concat([
    Buffer.from("ffd8", "hex"),
    Buffer.from("ffe00004aaaa", "hex"),
    Buffer.from("ffc0000b08", "hex"),
    Buffer.from([0x01, 0x90, 0x02, 0x58]),
    Buffer.alloc(8),
  ]);
  assert.deepEqual(imageSize(new Uint8Array(jpeg)), { width: 600, height: 400 });
});

test("unknown or truncated data has no size", () => {
  assert.equal(imageSize(new Uint8Array(40)), null);
  assert.equal(imageSize(new Uint8Array(4)), null);
});

test("fitImage never upscales and keeps the aspect ratio", () => {
  assert.deepEqual(fitImage({ width: 400, height: 200 }, 700), { width: 400, height: 200 });
  assert.deepEqual(fitImage({ width: 1568, height: 719 }, 712), { width: 712, height: 326 });
  assert.deepEqual(fitImage({ width: 500, height: 2000 }, 700), { width: 130, height: 520 });
});

test("only formats the host can draw have an extension", () => {
  assert.equal(imageExtension("image/webp"), "webp");
  assert.equal(imageExtension("image/svg+xml"), null);
});

test("real omp blobs are measured", { skip: !process.env.OMP_BLOBS }, () => {
  const dir = `${homedir()}/.omp/agent/blobs`;
  const files = readdirSync(dir).filter((f) => /\.(png|webp)$/.test(f)).slice(0, 50);
  for (const f of files) {
    if (statSync(`${dir}/${f}`).size < 100) continue;
    const size = imageSize(readFileSync(`${dir}/${f}`));
    assert.ok(size && size.width > 0 && size.height > 0, f);
  }
});

test("file URIs become Windows or POSIX paths", () => {
  assert.equal(fileUriPath("file:///C:/Users/dev/a%20b.png"), "C:/Users/dev/a b.png");
  assert.equal(fileUriPath("file:///home/pi/x.png"), "/home/pi/x.png");
  assert.equal(fileUriPath("https://example.com/x.png"), null);
  assert.equal(fileUriPath("file:///bad%zz"), null);
});

test("decodeBase64 round-trips bytes of every padding length", () => {
  for (const n of [0, 1, 2, 3, 4, 5, 255, 1000]) {
    const raw = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + 11) & 0xff));
    assert.deepEqual(Buffer.from(decodeBase64(raw.toString("base64"))), raw);
  }
  assert.throws(() => decodeBase64("ab!d"));
});
