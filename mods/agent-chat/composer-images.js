// Images pasted in the composer. They stay in the chat until the message is
// sent: a message is plain text with `[Image #N]` markers, and only markers
// still in the text are delivered. I/O is injected so this runs under Node.

const MARKER = /\[Image #(\d+)\]/g;

/** Saves the clipboard image to argv 1, or prints the path of a copied image file. */
export const CLIPBOARD_SCRIPT = `on run argv
try
set f to POSIX path of (the clipboard as «class furl»)
if f ends with ".png" or f ends with ".jpg" or f ends with ".jpeg" or f ends with ".gif" or f ends with ".webp" then return f
on error
set d to the clipboard as «class PNGf»
set h to open for access POSIX file (item 1 of argv) with write permission
write d to h
close access h
return item 1 of argv
end try
error "The copied file is not an image"
end run`;

export const imageMarker = (n) => `[Image #${n}]`;

/** Lowest number no staged image uses. */
export function nextImageNumber(images) {
  let n = 1;
  while (images.has(n)) n++;
  return n;
}

/** Numbers of the staged images `text` still mentions, in order, once each. */
export function imagesIn(text, images) {
  const found = [...String(text || "").matchAll(MARKER)].map((m) => Number(m[1]));
  return [...new Set(found)].filter((n) => images.has(n));
}

/** `text` without one image's marker. */
export function removeImageMarker(text, n) {
  return String(text || "").replace(new RegExp(`\\[Image #${n}\\] ?`, "g"), "");
}

/** Text and images of a message, in writing order; a repeated marker attaches once. */
export function splitMessage(text, images) {
  const parts = [];
  const seen = new Set();
  let at = 0;
  const addText = (s) => s && parts.push({ text: s });
  for (const m of text.matchAll(MARKER)) {
    const n = Number(m[1]);
    if (!images.has(n)) continue;
    addText(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (!seen.has(n)) parts.push({ image: n });
    seen.add(n);
  }
  addText(text.slice(at));
  return parts;
}

/** Images the agent's screen shows: "[Image #1]", "[Image 1]", "📎 1 media attached". */
export function screenImageCount(screen) {
  const text = String(screen || "");
  const media = [...text.matchAll(/📎 (\d+) media attached/g)].reduce((sum, m) => sum + Number(m[1]), 0);
  return media + (text.match(/\[Image #?\d+\]/g) || []).length;
}

/**
 * Types a message with images into the agent's prompt and submits it. Nothing
 * is submitted unless every image attached; a failure takes back what was typed.
 * @param {object} o
 * @param {string} o.text
 * @param {Map<number, any>} o.images
 * @param {(n: number) => Promise<string>} o.put path of the image on the agent's machine
 * @param {(text: string) => Promise<any>} o.paste pastes without Enter
 * @param {() => Promise<string|null>} o.read visible screen
 * @param {(keys: string[]) => Promise<any>} o.keys
 * @param {(ms: number) => Promise<any>} o.wait
 * @param {() => boolean} o.idle whether Esc cannot interrupt a turn
 */
export async function deliverMessage({ text, images, put, paste, read, keys, wait, idle }) {
  const parts = splitMessage(text, images);
  const paths = new Map();
  for (const part of parts) if (part.image) paths.set(part.image, await put(part.image));
  let typed = 0;
  try {
    for (const part of parts) {
      if (part.text) {
        // Control characters would end the paste or act as keys.
        const clean = part.text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
        typed += [...clean].length;
        if (clean) await paste(clean);
        continue;
      }
      const before = screenImageCount(await read());
      // A failed attach leaves the path as text, so count all of it.
      typed += paths.get(part.image).length;
      await paste(paths.get(part.image));
      let attached = false;
      for (let i = 0; i < 25 && !attached; i++) {
        attached = screenImageCount(await read()) > before;
        if (!attached) await wait(200);
      }
      if (!attached) throw new Error("The agent did not attach the image, so nothing was sent");
    }
  } catch (err) {
    if (typed) await keys(Array(typed).fill("backspace"));
    // Antigravity holds media outside the text; only Esc drops it.
    if (typed && /📎 \d+ media attached/.test((await read()) || "")) {
      if (idle()) await keys(["esc"]);
      else throw new Error(`${err.message}. Remove the attached media in the terminal before retrying`);
    }
    throw err;
  }
  await keys(["enter"]);
}
