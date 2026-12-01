// Gives a fresh OpenCode TUI a session, so its model can be set by API.
//
// OpenCode creates the session on the first prompt; until then no API call can
// reach that TUI's model. `POST /api/session` creates one with the model set,
// and the idle TUI is reopened on it with `opencode --session <id>`. No picker
// is driven. I/O is injected so this runs under plain Node in tests.

/** Flags that can be carried over to the reopened TUI. */
const KEPT_FLAGS = new Set(["--auto", "--yolo"]);

const isOpenCode = (argv) => /(?:^|\/)opencode(?:\.exe)?$/.test(argv?.[0] || "");

/**
 * Session id a TUI was opened on (`opencode --session ses_…`), or null. Herdr
 * has no record of a session until its first turn, so argv is the only source.
 * @param {unknown} argv
 * @returns {string|null}
 */
export function openCodeArgvSession(argv) {
  if (!Array.isArray(argv) || !isOpenCode(argv)) return null;
  for (let i = 1; i < argv.length; i++) {
    const inline = /^--session=(ses_[A-Za-z0-9]+)$/.exec(argv[i]);
    if (inline) return inline[1];
    if ((argv[i] === "--session" || argv[i] === "-s") && /^ses_[A-Za-z0-9]+$/.test(argv[i + 1] || "")) return argv[i + 1];
  }
  return null;
}

/**
 * The API's model reference. "default" is explicit: the TUI keeps the previous
 * variant when the field is left out.
 * @param {{modelID?: string, id?: string, providerID: string}} model
 * @param {string|null} variant
 */
export function openCodeModelRef(model, variant) {
  return { id: model.modelID || model.id, providerID: model.providerID, variant: variant || "default" };
}

/**
 * Why a TUI must not be reopened, or null when it holds nothing to lose.
 * @param {any} info `hc get` of the terminal
 * @param {string} screen its visible text
 * @returns {string|null}
 */
export function attachBlocker(info, screen) {
  const fg = info?.foreground;
  if (!isOpenCode(fg?.argv)) return "OpenCode is not in the foreground";
  if ((info.turn ?? 0) > 0 || Object.keys(info.records || {}).length > 0 || openCodeArgvSession(fg.argv)) {
    return "its session is still loading, try again";
  }
  if (info.status?.state && info.status.state !== "idle") return "OpenCode is busy";
  if (info.title && info.title !== "OpenCode") return "its session is still loading, try again";
  // Without a shell underneath, ending OpenCode would end the terminal.
  if (!fg.pid || fg.pid === info.pid) return "this terminal has no shell under OpenCode; send a message first";
  if (fg.argv.slice(1).some((arg) => !KEPT_FLAGS.has(arg))) {
    return "OpenCode was started with custom options; send a message first";
  }
  if (!/Ask anything/.test(screen)) return "clear the text or close the dialog in the Original view first";
  return null;
}

/**
 * Creates a session with the model and reopens the TUI on it.
 * @param {object} io
 * @param {any} io.model catalogue entry
 * @param {string|null} io.variant
 * @param {() => Promise<any>} io.get `hc get`
 * @param {() => Promise<string>} io.read visible screen
 * @param {(method: string, path: string, body?: object) => Promise<any>} io.api
 * @param {(pid: number) => Promise<void>} io.stop ends the TUI process
 * @param {(line: string) => Promise<void>} io.run submits a shell command
 * @param {(ms: number) => Promise<any>} io.wait
 * @returns {Promise<string>} the session id
 */
export async function attachOpenCodeSession({ model, variant, get, read, api, stop, run, wait }) {
  const check = async () => {
    const info = await get();
    const blocker = attachBlocker(info, await read());
    if (blocker) throw new Error(blocker);
    return info.foreground;
  };
  const { cwd } = await check();
  const created = await api("POST", "/api/session", {
    model: openCodeModelRef(model, variant),
    location: { directory: cwd },
  });
  const session = created?.data?.id;
  if (!/^ses_[A-Za-z0-9]+$/.test(session || "")) throw new Error("OpenCode did not create a session");

  // Checked again: a prompt may have been typed while the session was created.
  let fg;
  try {
    fg = await check();
  } catch (err) {
    await api("DELETE", `/api/session/${session}`).catch(() => {});
    throw err;
  }
  const command = ["opencode", ...fg.argv.slice(1), "--session", session].join(" ");
  const failed = (why) => new Error(`${why}. Run in the terminal: ${command}`);
  await stop(fg.pid);

  // The shell still runs its startup files: wait for a prompt that stays put.
  let ready = false;
  let last = null;
  for (let i = 0; i < 50 && !ready; i++) {
    await wait(150);
    const info = await get();
    if (info?.state !== "live") throw failed("The terminal closed");
    if (!/(?:^|[-/])(?:zsh|bash|fish|sh|nu)$/.test(info.foreground?.argv?.[0] || "")) continue;
    const text = (await read()).trim();
    ready = text !== "" && text === last;
    last = text;
  }
  if (!ready) throw failed("The shell did not come back");

  // `hc send` waits ~5 s for an agent turn that a shell command never starts,
  // so the attached TUI is the confirmation instead.
  let sendError = null;
  run(command).catch((err) => {
    sendError = err;
  });
  for (let i = 0; i < 60; i++) {
    await wait(150);
    if (openCodeArgvSession((await get())?.foreground?.argv) === session) return session;
    if (sendError) throw failed(String(sendError.message || sendError));
  }
  throw failed("OpenCode did not reopen");
}
