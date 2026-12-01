// Runs the harness's own `/new` and `/resume` in its terminal.
//
// The command is typed as key presses: `hc send` may wrap text in an <hc> tag
// (the harness then reads a prompt, not a command) and appends to any draft.
// I/O is injected so this runs under plain Node in tests.

/** Native command per harness, and how its resume picker looks while open. */
const HARNESSES = {
  "claude-code": { new: "/new", resume: "/resume", picker: /^\s*Resume session\b/m },
  codex: { new: "/new", resume: "/resume", picker: /Resume a previous session/ },
  opencode: { new: "/new", resume: "/sessions", picker: /Search sessions|pin\/unpin ctrl\+f/ },
  antigravity: { new: "/new", resume: "/resume", picker: /^\s*Conversations\s*$/m },
};
HARNESSES.agy = HARNESSES.antigravity;

/** Codex asks this after `/new` in a Git repository. */
const CODEX_WHERE = /Where should the new conversation run\?/;
const PICK_TRIES = 1500; // 5 minutes at 200 ms

export function sessionCommands(app) {
  return HARNESSES[app] || null;
}

/** Composer lines that hold exactly `command`, whatever prompt mark they carry. */
export function composerHits(text, command) {
  return String(text)
    .split("\n")
    .filter((line) => line.replace(/^[\s│┃❯›»>]+|[\s│┃]+$/g, "") === command).length;
}

/** Conversation text above the composer, ignoring footer and spacing changes. */
function screenBody(text) {
  const lines = String(text).split("\n").map((line) => line.trim()).filter(Boolean);
  const end = lines.findLastIndex((line) => /^[─━]{8,}$/.test(line));
  return lines.slice(0, end < 0 ? undefined : end).join("\n");
}

/** Highlighted conversation in Antigravity's picker; null on the current one. */
export function antigravityHighlight(text) {
  const list = String(text).split(/^\s*Conversations\s*$/m)[1] || "";
  const label = /^> (\S.*)$/m.exec(list)?.[1].trim().split(/\s{2,}/)[0];
  return label && !label.startsWith("[CURRENT]") ? label : null;
}

/** Session name in a terminal title: "OC | name", "name | folder"; "" when unnamed. */
export function titleSession(app, title) {
  const text = String(title || "").trim();
  if (app === "opencode") return text.startsWith("OC |") ? text.slice(4).trim() : "";
  const bar = text.lastIndexOf(" | ");
  return bar > 0 ? text.slice(0, bar).trim() : "";
}

/**
 * Runs one command and waits for the person's choice in any native dialog.
 * @param {object} io
 * @param {string} io.app
 * @param {"new"|"resume"} io.kind
 * @param {() => Promise<string>} io.read visible screen
 * @param {() => Promise<string>} io.title terminal title
 * @param {(keys: string[]) => Promise<any>} io.keys
 * @param {(ms: number) => Promise<any>} io.wait
 * @param {() => void} [io.onPicker] the native resume picker is on screen
 * @returns {Promise<{switched: boolean, name: string|null}>} `name` is the
 *   resumed session's, when the screen or title tells
 */
export async function runSessionCommand({ app, kind, read, title, keys, wait, onPicker }) {
  const harness = HARNESSES[app];
  const command = harness[kind];
  const initial = await read();
  if (harness.picker.test(initial)) {
    if (kind === "new") throw new Error("Close the session picker in the terminal first.");
  } else {
    const before = composerHits(initial, command);
    const oldTitle = await title();
    await keys([...command]);
    let typed = false;
    for (let i = 0; i < 12 && !typed; i++) {
      await wait(100);
      typed = composerHits(await read(), command) > before;
    }
    if (!typed) {
      await keys(Array(command.length).fill("backspace"));
      throw new Error(`The terminal's prompt is not empty or not ready, so ${command} was not sent.`);
    }
    await keys(["enter"]);
    if (kind === "new") return finishNew({ app, read, title, wait, oldTitle });
  }

  const oldTitle = await title();
  let text = "";
  let open = false;
  for (let i = 0; i < 30 && !open; i++) {
    await wait(200);
    text = await read();
    open = harness.picker.test(text);
  }
  if (!open) throw new Error(`The ${command} picker did not open. Check the terminal.`);
  onPicker?.();
  let highlight = null;
  for (let i = 0; i < PICK_TRIES; i++) {
    // Transient empty reads must not look like a closed picker.
    if (text && !harness.picker.test(text)) break;
    if (text && app.startsWith("a")) highlight = antigravityHighlight(text);
    await wait(200);
    text = await read();
  }
  await wait(1000);
  const newTitle = await title();
  if (app === "antigravity" || app === "agy") {
    // Esc brings back the screen as it was; its title never tells.
    const cancelled = screenBody(await read()) === screenBody(initial);
    return cancelled ? { switched: false, name: null } : { switched: Boolean(highlight), name: highlight };
  }
  if (app === "claude-code") return { switched: true, name: null };
  return { switched: newTitle !== oldTitle, name: titleSession(app, newTitle) || null };
}

/** Follows `/new`, including Codex's worktree question, to its outcome. */
async function finishNew({ app, read, title, wait, oldTitle }) {
  await wait(1000);
  if (app !== "codex") return { switched: true, name: null };
  let asked = false;
  for (let i = 0; i < PICK_TRIES; i++) {
    const text = await read();
    if (text && !CODEX_WHERE.test(text)) {
      if (!asked) break;
      await wait(1000);
      // Esc on the question keeps the named session.
      const name = titleSession(app, oldTitle);
      return { switched: !name || titleSession(app, await title()) !== name, name: null };
    }
    asked = true;
    await wait(200);
  }
  return { switched: !asked, name: null };
}
