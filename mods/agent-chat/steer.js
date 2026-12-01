// Turns a message the harness queued into a steer. `hc send` presses Enter,
// and what Enter does mid-turn is the harness's own setting: Claude Code and
// OpenCode join the running turn, Antigravity queues by default.

/** How often, and for how long, a just-sent message is looked for in the queue. */
const POLL_MS = 150;
const POLL_TRIES = 14;

/**
 * The key Antigravity offers for delivering its queued messages mid-turn, or
 * null when nothing is queued. Read from the queue rows ("▸ text… (alt+m to
 * send immediately)") below the last turn, so chat text quoting the hint is
 * ignored, "Send Immediately" setups are never toggled back into queueing,
 * and a rebound key is honoured.
 * @param {string} screen visible terminal text
 * @returns {string|null}
 */
export function antigravitySendNowKey(screen) {
  const lines = String(screen || "").trimEnd().split("\n");
  // The composer sits between the last two rules; the queue ends right above.
  const rules = lines.flatMap((line, i) => (/^─{20,}\s*$/.test(line) ? [i] : []));
  if (rules.length < 2) return null;
  const composer = rules[rules.length - 2];
  // With a draft there, the key would send the draft instead of the queue.
  if (lines.slice(composer + 1, rules[rules.length - 1]).join("").trim() !== ">") return null;
  const start = lines.findIndex((line, i) => i > (rules[rules.length - 3] ?? -1) && /^▸ /.test(line));
  if (start < 0 || start > composer) return null;
  const queue = lines.slice(start, composer).join(" ").replace(/\s+/g, " ").trim();
  return queue.match(/\(((?:[a-z]+\+)+[a-z0-9]+) to send immediately\)/)?.[1] || null;
}

/**
 * Inbox id of the copy of `text` OpenCode holds for after the turn, or null.
 * Only the newest match: an older identical message was queued on purpose.
 * @param {string} json `GET /api/session/<id>/inbox` body
 * @param {string} text
 * @returns {string|null}
 */
export function openCodeQueuedId(json, text) {
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const items = JSON.parse(json)?.data || [];
  const matches = items.filter((x) => x.type === "user" && x.delivery === "queue" && norm(x.payload?.text) === norm(text));
  return matches[matches.length - 1]?.id || null;
}

/**
 * Promotes a message just sent to a working agent when the harness queued it.
 * Never resends the text, so it cannot duplicate the message.
 * @param {object} o
 * @param {string|null} o.app harness name, as `agentApp` gives it
 * @param {string} o.text the message sent
 * @param {string|null} [o.session] OpenCode session id
 * @param {() => Promise<string|null>} o.read visible screen
 * @param {(key: string) => Promise<any>} o.press presses one key
 * @param {(args: string[]) => Promise<string>} o.api runs `opencode api`
 * @param {(ms: number) => Promise<any>} o.wait
 * @returns {Promise<boolean>} whether a queued message was promoted
 */
export async function promoteQueuedMessage({ app, text, session, read, press, api, wait }) {
  if (app === "opencode") {
    if (!session) return false;
    for (let i = 0; i < 3; i++) {
      const id = openCodeQueuedId(await api(["GET", `/api/session/${session}/inbox`]), text);
      if (id) {
        await api(["--data", '{"delivery":"steer"}', "PATCH", `/api/session/${session}/inbox/${id}`]);
        return true;
      }
      await wait(POLL_MS);
    }
    return false;
  }
  if (app !== "antigravity") return false;
  // The row is drawn a moment after Enter; with "Send Immediately" it never is.
  for (let i = 0; i < POLL_TRIES; i++) {
    const key = antigravitySendNowKey(await read());
    if (key) {
      await press(key);
      return true;
    }
    await wait(POLL_MS);
  }
  return false;
}
