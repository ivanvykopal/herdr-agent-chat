// Reads an oh-my-pi (`omp`) session straight from its JSONL transcript, so the
// chat shows the real Markdown, thinking and tool calls instead of a
// reconstruction of omp's terminal screen (box drawing, wrapped tool output).
//
// Mapping: omp does not tell the terminal which session it runs, so the file is
// found from what the terminal does show: its cwd picks the session folder
// (~/.omp/agent/sessions/<cwd encoded>/*.jsonl) and its title ("π ⠆ <session
// title>") picks the file inside it. Without a title match the newest file wins.
// The first read loads the tail of the file; later reads take only the lines
// appended since (`tail -n +N`), so a poll costs one small process.
//
// Entries: `message` rows (user / assistant / toolResult), `model_change`,
// `thinking_level_change`, `title` / `title_change`, and a few `custom_message`
// rows. Branches (`parentId`) are read in file order; omp appends, so the file
// order is the conversation the person saw.
import { hc, home, exec, agents, terminals } from "herdr";
import * as fs from "fs/promises";
import {
  INITIAL_TAIL_LINES,
  EARLIER_BATCH_LINES,
  readJsonlTail,
  readJsonlRange,
  runSh,
  tailFrom,
} from "./jsonl-tail.js";
import {
  textOf,
  clip,
  toolTitle,
  classifyTool,
  itemsToBlocks,
  terminalMachine,
  terminalLocalAddress,
} from "./transcript-blocks.js";
import { imageExtension } from "./image-files.js";

/** Session files looked at when matching a title; omp names files by start time. */
const CANDIDATES = 40;
/** How often the session file is looked for again while one is already read. */
const RELOCATE_MS = 10_000;

/** Wrapper tags omp puts around harness text that is not typed by the person. */
const HIDDEN_USER = /^\s*<(system-reminder|system-notice)\b/;

/**
 * omp's folder name for sessions started in `cwd`: home-relative paths become
 * "-Desktop-Ivan-Projects", anything else "--C--tmp--".
 * @param {string} cwd
 * @param {string} homeDir
 * @returns {string|null} null when `cwd` is the home folder itself or empty
 */
export function ompSessionDirName(cwd, homeDir) {
  // omp files everything under the OS temp folder as "-tmp-...", whatever its short or long name.
  const path = String(cwd || "")
    .replace(/[\\/]+$/, "")
    .replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]Local[\\/]Temp(?=[\\/]|$)/i, `${String(homeDir || "").replace(/[\\/]+$/, "")}/tmp`);
  if (!path) return null;
  const base = String(homeDir || "").replace(/[\\/]+$/, "");
  const flat = (text) => text.replace(/[\\/:]/g, "-");
  if (base) {
    const norm = path.replace(/\\/g, "/");
    const root = base.replace(/\\/g, "/");
    if (norm.toLowerCase() === root.toLowerCase()) return null;
    if (norm.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
      return `-${flat(norm.slice(root.length + 1))}`;
    }
  }
  return `--${flat(path.replace(/^[\\/]/, ""))}--`;
}

/**
 * A terminal or session title reduced to the session's own name: omp prefixes
 * the terminal title with "π" and a braille spinner while it works.
 * @param {string} title
 * @returns {string}
 */
export function ompTitleKey(title) {
  return String(title || "")
    .replace(/^\s*π\s*/, "")
    .replace(/^[\u2800-\u28ff]\s*/, "")
    .trim();
}

/**
 * Display name for an omp model id ("anthropic/claude-sonnet-5-5" ->
 * "Claude Sonnet 5.5"); null for an empty id.
 * @param {string|null|undefined} id
 * @returns {string|null}
 */
export function ompModelLabel(id) {
  if (!id) return null;
  const bare = String(id).split("/").pop().replace(/(\d)-(\d)/g, "$1.$2");
  return bare
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => (/^gpt$/i.test(word) ? "GPT" : word[0].toUpperCase() + word.slice(1)))
    .join(" ");
}

/** Files a hashline `edit` input touches: its `[path#TAG]` headers. */
function hashlineFiles(input) {
  if (typeof input !== "string") return [];
  return [...input.matchAll(/^\[([^\]\n]+?)#[0-9A-Za-z]{4}\]\s*$/gm)].map((m) => m[1]);
}

/**
 * Session candidates from one `stat -c %Y` row per file, a "---" line, then each
 * file's first line (omp's `title` entry when it has one), all in `paths` order.
 * @param {string} stdout
 * @param {string[]} paths
 * @returns {{path: string, mtime: number, title: string|null}[]}
 */
export function parseOmpCandidates(stdout, paths) {
  const [ages = "", heads = ""] = String(stdout).split(/\r?\n---\r?\n/);
  const times = ages.split(/\r?\n/).filter(Boolean);
  const firsts = heads.split(/\r?\n/);
  if (times.length !== paths.length) return [];
  return paths.map((path, i) => {
    let title = null;
    try {
      const first = JSON.parse(firsts[i]);
      if (first?.type === "title" && typeof first.title === "string") title = first.title;
    } catch {}
    return { path, mtime: Number(times[i]) || 0, title };
  });
}

/**
 * The omp session file for a terminal among `candidates` (newest first).
 * @param {{path: string, mtime: number, title: string|null}[]} candidates
 * @param {string} terminalTitle
 * @returns {string|null}
 */
export function pickOmpSession(candidates, terminalTitle) {
  if (!candidates.length) return null;
  const key = ompTitleKey(terminalTitle);
  const byRecent = [...candidates].sort((a, b) => b.mtime - a.mtime);
  if (key) {
    const hit = byRecent.find((c) => c.title && ompTitleKey(c.title) === key);
    if (hit) return hit.path;
  }
  return byRecent[0].path;
}

export class OmpTranscript {
  constructor(terminal) {
    this.terminal = terminal;
    this.machine = terminalMachine(terminal);
    this.localTerminal = terminalLocalAddress(terminal);
    this.remoteHome = null;
    this.path = null;
    this.titleSeen = null;
    this.locatedAt = 0;
    this.lines = 0;
    this.startLine = 1;
    this.hasEarlier = false;
    this.rawLines = [];
    this.items = [];
    this.tools = new Map();
    this.turn = 0;
    this.turnStart = 0;
    this.model = null;
    this.effort = null;
    this.title = null;
    this._blocks = null;
    this._working = null;
  }

  /** Forgets everything read, for a different session file. */
  reset() {
    this.lines = 0;
    this.startLine = 1;
    this.hasEarlier = false;
    this.rawLines = [];
    this.clearItems();
    this.model = null;
    this.effort = null;
    this.title = null;
    this._blocks = null;
    this._working = null;
  }

  clearItems() {
    this.items = [];
    this.tools = new Map();
    this.turn = 0;
    this.turnStart = 0;
  }

  /** The home folder of the machine the terminal runs on. */
  async resolveHome() {
    if (!this.machine) return home().replace(/\\/g, "/");
    if (!this.remoteHome) {
      const res = await exec("sh", ["-lc", 'printf "%s" "$HOME"'], { on: this.machine });
      if (res.code === 0 && res.stdout.trim()) this.remoteHome = res.stdout.trim();
    }
    return this.remoteHome ?? null;
  }

  /** File names in a folder here or on the terminal's machine; empty when it is missing. */
  async listDir(dir) {
    if (!this.machine) {
      try {
        return await fs.readdir(dir);
      } catch {
        return [];
      }
    }
    const res = await runSh('ls -1 "$1" 2>/dev/null', [dir], this.machine);
    return res?.code === 0 ? res.stdout.split("\n").filter(Boolean) : [];
  }

  /**
   * Finds this terminal's session file; null when none is found (not an omp
   * terminal on this machine, or no session written yet).
   * @param {string} terminalTitle
   * @returns {Promise<string|null>}
   */
  async locate(terminalTitle) {
    const now = Date.now();
    if (this.path && terminalTitle === this.titleSeen && now - this.locatedAt < RELOCATE_MS) {
      return this.path;
    }
    this.titleSeen = terminalTitle;
    this.locatedAt = now;

    const res = await hc(["get", this.terminal, "--json"]);
    if (res.code !== 0) return this.path;
    let info;
    try {
      info = JSON.parse(res.stdout);
    } catch {
      return this.path;
    }
    const h = await this.resolveHome();
    if (!h) return this.path;
    const root = `${h}/.omp/agent/sessions`;
    // The foreground process knows where the agent runs; the terminal's own cwd can be stale.
    const dirs = [...new Set([info?.foreground?.cwd, info?.cwd].map((c) => ompSessionDirName(c, h)).filter(Boolean))];
    const paths = [];
    for (const dir of dirs) {
      const names = await this.listDir(`${root}/${dir}`);
      // File names start with the start time, so the last ones are the newest sessions.
      for (const name of names.filter((n) => n.endsWith(".jsonl")).sort().slice(-CANDIDATES)) {
        paths.push(`${root}/${dir}/${name}`);
      }
    }
    if (!paths.length) return this.path;

    // The host's fs has no stat, so two `stat` / `head` calls over every file
    // read each one's age and first line, where omp keeps the session title.
    const scan = await runSh('stat -c "%Y" "$@"; printf "\\n---\\n"; head -q -n 1 "$@"', paths, this.machine);
    if (!scan || scan.code !== 0) return this.path;
    const found = parseOmpCandidates(scan.stdout, paths);
    if (!found.length) return this.path;

    const path = pickOmpSession(found, terminalTitle);
    if (path !== this.path) {
      this.path = path;
      this.reset();
    }
    return this.path;
  }

  /**
   * Reads what was appended since the last call.
   * @param {boolean} agentWorking
   * @returns {Promise<{blocks: object[], changed: boolean} | null>} null when no transcript exists.
   */
  async refresh(agentWorking) {
    const title = (agents().find((a) => a.address === this.terminal) || terminals().find((t) => t.address === this.terminal))?.title ?? "";
    const before = this.path;
    const path = await this.locate(title);
    if (!path) return null;
    let lines;
    if (this.lines === 0) {
      const tail = await readJsonlTail(path, INITIAL_TAIL_LINES, this.machine);
      if (!tail) return null;
      this.lines = tail.totalLines;
      this.startLine = tail.startLine;
      this.hasEarlier = tail.hasEarlier;
      lines = tail.lines;
    } else {
      const res = await tailFrom(path, this.lines + 1, this.machine);
      if (!res || res.code !== 0) return null;
      const end = res.stdout.lastIndexOf("\n");
      const complete = end >= 0 ? res.stdout.slice(0, end) : "";
      lines = complete ? complete.split("\n") : [];
      this.lines += lines.length;
    }
    for (const line of lines) {
      this.rawLines.push(line);
      this.ingestLine(line);
    }
    const changed = lines.length > 0 || before !== path || agentWorking !== this._working;
    this._working = agentWorking;
    if (changed || !this._blocks) this._blocks = this.blocks(agentWorking);
    return { blocks: this._blocks, changed };
  }

  async loadEarlier(batchLines = EARLIER_BATCH_LINES) {
    if (!this.path || !this.hasEarlier || this.startLine <= 1) {
      return { blocks: this._blocks || [], changed: false, hasEarlier: false };
    }
    const from = Math.max(1, this.startLine - batchLines);
    const older = await readJsonlRange(this.path, from, this.startLine - 1, this.machine);
    this.startLine = from;
    this.hasEarlier = from > 1;
    if (!older.length) {
      return { blocks: this._blocks || [], changed: false, hasEarlier: this.hasEarlier };
    }
    this.rawLines = [...older, ...this.rawLines];
    this.clearItems();
    for (const line of this.rawLines) this.ingestLine(line);
    this._blocks = this.blocks(this._working);
    return { blocks: this._blocks, changed: true, hasEarlier: this.hasEarlier };
  }

  ingestLine(line) {
    if (!line) return;
    try {
      this.ingest(JSON.parse(line));
    } catch {
      // A malformed line is skipped; the rest of the transcript still reads.
    }
  }

  /** Marks `item` with the turn it belongs to and how long into it it ended. */
  stamp(item, entry) {
    const at = Date.parse(entry.timestamp);
    item.turn = this.turn;
    if (Number.isFinite(at) && this.turnStart) item.workedMs = Math.max(0, at - this.turnStart);
    return item;
  }

  /**
   * Pictures a tool returned become feed items. omp stores the bytes in its blob
   * folder and the row holds `blob:sha256:<hex>`; `machine` says where that
   * folder is, so the feed can fetch it from there.
   */
  addPictures(content, entry) {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (part?.type !== "image" || typeof part.data !== "string") continue;
      const hash = /^blob:sha256:([0-9a-f]{64})$/.exec(part.data)?.[1];
      const ext = imageExtension(part.mimeType);
      if (!hash || !ext) continue;
      const picture = { type: "picture", text: `omp-${hash}.${ext}`, path: `~/.omp/agent/blobs/${hash}`, machine: this.machine || undefined };
      this.items.push(this.stamp(picture, entry));
    }
  }

  ingest(entry) {
    if (!entry || typeof entry !== "object") return;
    switch (entry.type) {
      case "title":
      case "title_change":
        if (typeof entry.title === "string") this.title = entry.title;
        return;
      case "model_change":
        this.setModel(entry.model, entry.parentId != null);
        return;
      case "thinking_level_change":
        if (typeof entry.thinkingLevel === "string" && entry.thinkingLevel !== this.effort) {
          const notify = this.effort !== null;
          this.effort = entry.thinkingLevel;
          if (notify) this.items.push({ type: "notice", tone: "info", text: `Effort set to ${entry.thinkingLevel}` });
        }
        return;
      case "custom_message":
        this.ingestCustom(entry);
        return;
      case "message":
        this.ingestMessage(entry);
        return;
      default:
    }
  }

  setModel(model, announce) {
    if (typeof model !== "string" || !model || model === this.model) return;
    const notify = announce && this.model !== null;
    this.model = model;
    if (notify) this.items.push({ type: "notice", tone: "info", text: `Model set to ${ompModelLabel(model)}` });
  }

  /** Only rows omp itself shows the person become feed items. */
  ingestCustom(entry) {
    if (entry.display !== true) return;
    if (entry.customType === "skill-prompt") {
      const name = /User invoked the "([^"]+)" skill/.exec(String(entry.content))?.[1];
      this.items.push({ type: "notice", tone: "info", text: name ? `Skill: ${name}` : "Skill invoked" });
    } else if (entry.customType === "launch-completion" && typeof entry.content === "string") {
      this.items.push({ type: "notice", tone: "info", text: clip(entry.content.trim()) });
    }
  }

  ingestMessage(entry) {
    const message = entry.message;
    if (!message) return;
    const { content } = message;

    if (message.role === "user") {
      let text = "";
      let images = 0;
      for (const part of Array.isArray(content) ? content : [{ type: "text", text: content }]) {
        if (part?.type === "image") images++;
        else if (part?.type === "text" && typeof part.text === "string" && !HIDDEN_USER.test(part.text)) {
          text += (text ? "\n" : "") + part.text.trim();
        }
      }
      if (images) text = `${text}${text ? "\n\n" : ""}${images === 1 ? "🖼 1 image" : `🖼 ${images} images`}`;
      if (!text) return;
      this.turn++;
      const at = Date.parse(entry.timestamp);
      this.turnStart = Number.isFinite(at) ? at : 0;
      this.items.push({ type: "user", text });
      return;
    }

    if (message.role === "toolResult") {
      const tool = this.tools.get(message.toolCallId);
      if (!tool) return;
      tool.detail = clip(textOf(content));
      tool.status = message.isError ? "error" : "done";
      tool.hasFailure = Boolean(message.isError);
      this.stamp(tool, entry);
      this.addPictures(content, entry);
      return;
    }

    if (message.role !== "assistant" || !Array.isArray(content)) return;
    // The model that wrote the latest reply is the one the session is on; no notice for it.
    if (message.model) this.setModel(message.provider ? `${message.provider}/${message.model}` : message.model, false);
    for (const part of content) {
      if (part?.type === "text" && part.text?.trim()) {
        const last = this.items[this.items.length - 1];
        if (last?.type === "assistant" && last.entryId === entry.id) last.text += `\n\n${part.text}`;
        else this.items.push(this.stamp({ type: "assistant", text: part.text, entryId: entry.id }, entry));
      } else if (part?.type === "thinking" && part.thinking?.trim()) {
        this.items.push(this.stamp({ type: "thought", text: part.thinking, status: "done" }, entry));
      } else if (part?.type === "toolCall") {
        const input = part.arguments && typeof part.arguments === "object" ? part.arguments : {};
        const summary = part.intent || input.i;
        const classified = classifyTool(part.name, input);
        const changedFiles = classified.action === "edit" && !classified.changedFiles.length
          ? hashlineFiles(input.input)
          : classified.changedFiles;
        const tool = this.stamp(
          {
            type: "tool",
            name: part.name,
            input,
            action: classified.action,
            changedFiles,
            title: toolTitle(part.name, summary ? { ...input, toolSummary: summary } : input),
            detail: "",
            status: "running",
            hasFailure: false,
          },
          entry
        );
        this.tools.set(part.id, tool);
        this.items.push(tool);
      }
    }
    if (message.stopReason === "aborted") {
      this.items.push({ type: "notice", tone: "info", text: "Interrupted" });
    } else if (message.stopReason === "error") {
      this.items.push({ type: "notice", tone: "error", text: clip(String(message.errorMessage || "The request failed").trim()) });
    }
  }

  blocks(agentWorking) {
    return itemsToBlocks(this.items, agentWorking);
  }
}
