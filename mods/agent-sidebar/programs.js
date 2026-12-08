// The programs the launcher offers, as the person arranged them: which come first, which are
// put away, and the ones added by hand. Pure: it imports nothing from the app, so Node can test it.
//
// Two places hold it. The order and what is hidden are this mod's (shared state, PROGRAMS_KEY).
// A program added or changed is the app's: an entry with `run` in programs.json, which is what
// knownAgents() lists, so every menu that starts agents offers it and its sessions show its name.

// { order: [key...], hidden: [key...] }. "shell" is the plain shell's key in `order`.
export const PROGRAMS_KEY = "agent-sidebar.programs";
export const SHELL = "shell";

const keyOf = program => program?.key ?? SHELL;

// What the launcher lists and what the editor keeps under "Hidden". `choices`: the installed
// agents, in knownAgents' order. `shown` starts with whatever `order` names, in that order; a
// program it does not name (installed since) follows, in the order it came. null is the shell,
// which leads until it is moved and is never hidden.
export function arrange(choices, prefs) {
  const order = Array.isArray(prefs?.order) ? prefs.order : [];
  const hiddenKeys = new Set(Array.isArray(prefs?.hidden) ? prefs.hidden : []);
  const all = [null, ...choices];
  const rank = program => { const at = order.indexOf(keyOf(program)); return at < 0 ? order.length : at; };
  const shown = all.filter(program => !program || !hiddenKeys.has(program.key))
    .map((program, i) => ({ program, i })).sort((a, b) => rank(a.program) - rank(b.program) || a.i - b.i).map(entry => entry.program);
  return { shown, hidden: choices.filter(program => hiddenKeys.has(program.key)) };
}

// The preferences after the program `key` moves `by` places among the shown ones. It stops at
// the ends. The order then names every shown program, so it no longer follows knownAgents'.
export function moved(choices, prefs, key, by) {
  const keys = arrange(choices, prefs).shown.map(keyOf);
  const at = keys.indexOf(key);
  const to = at + by;
  if (at < 0 || to < 0 || to >= keys.length) return prefs ?? {};
  keys.splice(to, 0, ...keys.splice(at, 1));
  return { ...prefs, order: keys };
}

// Put away, or brought back at the end of the list. The shell stays.
export function hidden(choices, prefs, key, hide) {
  if (key === SHELL) return prefs ?? {};
  const was = Array.isArray(prefs?.hidden) ? prefs.hidden.filter(k => k !== key) : [];
  const order = arrange(choices, prefs).shown.map(keyOf).filter(k => k !== key);
  return { ...prefs, order: hide ? order : [...order, key], hidden: hide ? [...was, key] : was };
}

// Forgotten: a program deleted from programs.json leaves no trace here either.
export function forgotten(prefs, key) {
  return {
    ...prefs,
    order: (Array.isArray(prefs?.order) ? prefs.order : []).filter(k => k !== key),
    hidden: (Array.isArray(prefs?.hidden) ? prefs.hidden : []).filter(k => k !== key),
  };
}

// "Claude (Opus)" → "claude-opus": the key a new program gets in programs.json.
export const slug = name => String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// A typed command as the argv Herdr starts: words split on spaces, quotes kept together
// ('claude --model "opus 4"'). null when a quote is left open.
export function splitCommand(text) {
  const argv = [];
  let word = null;
  let quote = null;
  const chars = String(text ?? "");
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < chars.length && '"\\$`'.includes(chars[i + 1])) word += chars[++i];
      else word += c;
    } else if (c === '"' || c === "'") { quote = c; word ??= ""; }
    else if (c === "\\" && i + 1 < chars.length) word = (word ?? "") + chars[++i];
    else if (/\s/.test(c)) { if (word != null) argv.push(word); word = null; }
    else word = (word ?? "") + c;
  }
  if (quote) return null;
  if (word != null) argv.push(word);
  return argv;
}

// The argv as it would be typed, for the form to show.
export const joinCommand = argv => (argv ?? []).map(word => /^[A-Za-z0-9_@%+=:,./~-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`).join(" ");

// programs.json's text as its object; a missing file is an empty table. Throws on invalid JSON,
// or on a file that is not a table: neither is something to write over.
export function parsePrograms(text) {
  if (text == null || !text.trim()) return { programs: {} };
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("programs.json is not an object");
  if (data.programs != null && (typeof data.programs !== "object" || Array.isArray(data.programs))) throw new Error("programs.json's programs is not an object");
  return data;
}

const print = data => `${JSON.stringify(data, null, 2)}\n`;

// The keys programs.json gives a `run`: the ones added or changed by hand, which can be
// edited as written and deleted. Empty for a file that cannot be read.
export function ownKeys(text) {
  try { return Object.entries(parsePrograms(text).programs ?? {}).filter(([, entry]) => Array.isArray(entry?.run)).map(([key]) => key); }
  catch { return []; }
}

// programs.json with `fields` laid over the entry `key` (made if absent); a field given as
// undefined is taken out. Everything else in the file stays as it was.
export function withProgram(text, key, fields) {
  const data = parsePrograms(text);
  const entry = { ...(data.programs?.[key] ?? {}) };
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) delete entry[name];
    else entry[name] = value;
  }
  return print({ ...data, programs: { ...data.programs, [key]: entry } });
}

// programs.json without the entry `key`: a program added by hand is gone, one of Herdr's own
// goes back to how Herdr starts it.
export function withoutProgram(text, key) {
  const data = parsePrograms(text);
  const programs = { ...data.programs };
  delete programs[key];
  return print({ ...data, programs });
}

// The look a new program borrows from one already in the table: its icon and how it is drawn.
export const lookOf = program => program?.icon
  ? { icon: program.icon, tint: Boolean(program.tint), ...(program.tile ? { tile: program.tile } : {}), ...(program.color ? { color: program.color } : {}) }
  : {};

// The program whose command a typed one starts: "claude --model opus" is Claude Code's.
// Null when its first word is no known program's.
export function likeOf(argv, known) {
  const first = String(argv?.[0] ?? "").split("/").pop();
  if (!first) return null;
  return known.find(program => program.key === first || program.run?.[0] === first) ?? null;
}

// What the form asks to save, checked: { key, name, run } or { error }. `editing`: the key
// being changed, null for a new one. `taken`: the keys of every program already offered.
export function checked({ name, command }, taken, editing = null) {
  const label = String(name ?? "").trim();
  if (!label) return { error: "Give it a name" };
  if (label.length > 40) return { error: "A name is at most 40 characters" };
  const run = splitCommand(String(command ?? "").trim() || label);
  if (!run) return { error: "The command has a quote left open" };
  if (!run.length) return { error: "Give it a command to run" };
  const key = editing ?? slug(label);
  if (!key) return { error: "The name needs a letter or a digit" };
  if (key === SHELL || (!editing && taken.includes(key))) return { error: `There is already a program called ${label}` };
  return { key, name: label, run };
}
