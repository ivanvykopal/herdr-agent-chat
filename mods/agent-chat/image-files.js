// Pictures an agent's tools returned (omp keeps them as files under its blob
// folder). The host only loads images from the app's own folder, and `image()`
// needs a size, so a picture is copied there once and measured from its header.

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** File extension for an image MIME type; null for a format the host cannot draw. */
export function imageExtension(mime) {
  return EXTENSIONS[String(mime || "").toLowerCase()] ?? null;
}

/**
 * Path of a `file://` URI: `file:///C:/a%20b.png` → `C:/a b.png`,
 * `file:///home/x.png` → `/home/x.png`; null for any other scheme.
 */
export function fileUriPath(uri) {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(String(uri || ""));
  if (!m) return null;
  let path;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

const be16 = (b, i) => (b[i] << 8) | b[i + 1];
const be32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le16 = (b, i) => b[i] | (b[i + 1] << 8);
const le24 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const le32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const tag = (b, i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));

/**
 * Pixel size of a PNG, JPEG, GIF or WebP from its header.
 * @param {Uint8Array} b
 * @returns {{width: number, height: number}|null}
 */
export function imageSize(b) {
  if (!b || b.length < 24) return null;
  let size = null;
  if (b[0] === 0x89 && tag(b, 1, "PNG")) {
    size = { width: be32(b, 16), height: be32(b, 20) };
  } else if (tag(b, 0, "GIF8")) {
    size = { width: le16(b, 6), height: le16(b, 8) };
  } else if (tag(b, 0, "RIFF") && tag(b, 8, "WEBP")) {
    if (tag(b, 12, "VP8 ")) size = { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
    else if (tag(b, 12, "VP8L")) {
      const bits = le32(b, 21);
      size = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    } else if (tag(b, 12, "VP8X")) size = { width: le24(b, 24) + 1, height: le24(b, 27) + 1 };
  } else if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        size = { width: be16(b, i + 7), height: be16(b, i + 5) };
        break;
      }
      i += marker === 0xff || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) ? 1 : 2 + be16(b, i + 2);
    }
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/**
 * Display size inside a column: never upscaled, never wider than the column,
 * never taller than `maxHeight`; the aspect ratio is kept.
 * @returns {{width: number, height: number}}
 */
export function fitImage({ width, height }, maxWidth, maxHeight = 520) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes of a standard base64 string (the host has no `atob`). */
export function decodeBase64(text) {
  const s = text.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = B64.indexOf(s[i]);
    if (v < 0) throw new Error("invalid base64");
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}
