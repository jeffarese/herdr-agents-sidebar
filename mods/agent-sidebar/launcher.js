// The window behind each machine's +: choose a folder, then a shell or an agent to start there.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, knownAgents, machines, spaces, panes, focused, run, exec, home, appHome, window, readTextFile, writeTextFile, closeOverlay, props, shared, setShared } from "herdr";
import { newSessionAction, blockOf, blockFile, BLOCK_RATIO } from "./model.js";
import {
  RECENT_KEY, LAST_KEY, SCAN_KEY, AGENTS_KEY, SCAN_MS, SCAN, LIST, GROUPS, machineKey, basename, tilde,
  parseScan, parseList, pathQuery, knownFolders, searchFolders, insideFolders, remember, placement,
} from "./folders.js";
import {
  PROGRAMS_KEY, SHELL, arrange, moved, hidden, forgotten, splitCommand, joinCommand, ownKeys,
  withProgram, withoutProgram, lookOf, likeOf, checked,
} from "./programs.js";

export const LAUNCHER = { width: 400, height: 560 };
const ART = "mods/agent-sidebar/";
const glyph = (name, size = 14) => svg(`${ART}${name}.svg`).size(size).flex_none();
const ROW = 30;
// Programs shown before the list scrolls.
const PROGRAMS_SHOWN = 6;
const NEXT_MACHINE = "agent_sidebar::NextMachine";
const PREV_MACHINE = "agent_sidebar::PrevMachine";
const NEXT_PROGRAM = "agent_sidebar::NextProgram";
const PREV_PROGRAM = "agent_sidebar::PrevProgram";
const BACK = "agent_sidebar::LauncherBack";
// The key context while the programs are being arranged or one is being written: its ⇥ and
// Esc are its own, not the launcher's.
const EDITOR = "SessionPrograms";
// ⌘E on a Mac, where ⌥E is a dead key; elsewhere ⌃E belongs to the text field.
const editKey = () => window()?.platform === "macos" ? "cmd-e" : "alt-e";
const editKeyLabel = () => window()?.platform === "macos" ? "⌘E" : "Alt+E";

export function initLauncher(view, initial, cx) {
  view.query = "";
  view.index = 0;
  // "pick": a folder and a program. "programs": the list being arranged. "form": one being written.
  view.mode = "pick";
  view.row = 0;
  view.form = null;
  view.file = null; // programs.json as last read: { own: the keys it gives a run }
  view.handle = cx.focus_handle();
  view.scroll = ScrollHandle.new();
  // The programs' own lists: in the picker, and while they are arranged. (Made here: a handle
  // cannot be made while rendering.)
  view.programScroll = ScrollHandle.new();
  view.editorScroll = ScrollHandle.new();
  view.input = InputState.new({ placeholder: "Search folders or type a path…" });
  view.input.on("change", (_e, cx) => typed(view, view.input.value(), cx));
  view.input.on("submit", () => start(view, highlighted(view)));
  view.input.focus();
  // The window binds ⇥ to "focus the next control", which takes the key before on_key_down
  // hears it. Bindings in the launcher's own key context come first (the keymap is the app's:
  // once is enough).
  // ⌥↑↓ the same way: a text field moves its cursor with them, and the program would not.
  // (The flag is this set's: a reload from the set before must still bind what it lacks.)
  if (!globalThis.sessionLauncherKeys2) {
    globalThis.sessionLauncherKeys2 = true;
    const keys = context => [
      { keystroke: "tab", action: NEXT_MACHINE, context },
      { keystroke: "shift-tab", action: PREV_MACHINE, context },
      { keystroke: "alt-down", action: NEXT_PROGRAM, context },
      { keystroke: "alt-up", action: PREV_PROGRAM, context },
    ];
    // Esc closes a popup. While arranging, it goes back a step instead.
    const editor = context => [...keys(context), { keystroke: "escape", action: BACK, context }];
    // The search field's own context too, in case it binds the key for itself.
    try { cx.bind_keys?.([...keys("SessionLauncher"), ...keys("SessionLauncher > Input"), ...editor(EDITOR), ...editor(`${EDITOR} > Input`)]); }
    catch { try { cx.bind_keys?.([...keys("SessionLauncher"), ...editor(EDITOR)]); } catch { /* The keys reach on_key_down instead. */ } }
  }
  // A popup can take the keyboard after its first frame.
  cx.timer?.after?.(300, () => { if (view.mode === "pick") view.input.focus(); });
  useMachine(view, initial.machine ?? null, initial, cx);
  cx.spawn(async cx => { await readFile(view); cx.notify(); });
}

const programsPath = () => `${appHome()}/programs.json`;

// Which programs programs.json starts in its own way: those can be changed as written, and deleted.
async function readFile(view) {
  try { view.file = { own: ownKeys(await readTextFile(programsPath())) }; }
  catch { view.file ??= { own: [] }; }
}

// Everything that belongs to one machine: on opening, and again each time ⇥ or a click in the
// header moves to another. What was typed stays, so the same search runs there.
function useMachine(view, machine, initial, cx) {
  view.machine = machine;
  view.key = machineKey(machine);
  // A space's own +: the session joins that space, whatever its folder.
  view.space = initial.space ?? null;
  view.chosen = initial.folder ? { path: initial.folder, tag: initial.tag ?? "Picked" } : null;
  view.index = 0;
  // "tab" or "space" once the person picks one, kept across folders; null follows the folder.
  view.where = null;
  // The program Enter starts: "shell" or a program key once ⌥↑↓ moves it; null: the last started.
  view.program = null;
  view.listing = null; // LIST's answer for the folder a typed path names
  view.listed = null; // which folder that is
  view.failed = false;
  view.scanned = shared(SCAN_KEY)?.[view.key] ?? null;
  view.home = machine == null ? home() : view.scanned?.home ?? null;
  // The last answer shows at once; a fresh one replaces it.
  view.all = shared(AGENTS_KEY)?.[view.key] ?? [];
  view.choices = view.all.filter(agent => agent.installed);
  view.loading = !view.choices.length;
  view.scroll.scroll_to_item(0);
  reveal(view);
  // Answers that arrive after the person moved to another machine are kept, not shown.
  const key = view.key;
  cx.spawn(async cx => {
    let all = null;
    try {
      all = await knownAgents({ on: machine });
      setShared(AGENTS_KEY, { ...shared(AGENTS_KEY), [key]: all });
    } catch { /* Said below, if still on this machine. */ }
    if (view.machine !== machine) return;
    if (all) { view.all = all; view.choices = all.filter(agent => agent.installed); reveal(view); }
    else view.failed = true;
    view.loading = false;
    cx.notify();
  });
  if (!view.scanned || Date.now() - view.scanned.at > SCAN_MS) cx.spawn(async cx => {
    try {
      const result = await exec("sh", ["-c", SCAN], { on: machine, timeout: 8000 });
      if (result.code !== 0) return;
      const found = parseScan(result.stdout);
      const scanned = { ...found, at: Date.now() };
      setShared(SCAN_KEY, { ...shared(SCAN_KEY), [key]: scanned });
      if (view.machine !== machine) return;
      view.scanned = scanned;
      view.home ??= found.home;
      cx.notify();
    } catch { /* The open and recent folders are still offered. */ }
  });
  const path = pathQuery(view.query);
  if (path) list(view, path.dir, cx);
}

// The machines ⇥ moves between: the ready ones, and the one shown even if it is not.
function hosts(view) {
  return machines().filter(host => host.layout === "ready" || (host.name ?? null) === view.machine);
}

function switchMachine(view, machine, cx) {
  if (machine === view.machine || view.mode !== "pick") return;
  useMachine(view, machine, {}, cx);
  view.input.focus();
}

function cycleMachine(view, by, cx) {
  const names = hosts(view).filter(host => host.layout === "ready").map(host => host.name ?? null);
  if (!names.length) return;
  const at = names.indexOf(view.machine);
  const next = at < 0 ? (by > 0 ? 0 : names.length - 1) : (at + by + names.length) % names.length;
  switchMachine(view, names[next], cx);
}

function typed(view, value, cx) {
  const before = view.query;
  if (value === before) return;
  // "/" after a search, or after part of a name in a path, goes into the folder chosen:
  // "herd/" → "~/workspace/herdr/", "~/src/ap/" → "~/src/api/".
  if (value === `${before}/` && before.trim()) {
    const { folder } = current(view);
    if (folder && (!pathQuery(before) || folder.tag !== "This folder")) {
      value = `${tilde(folder.path, view.home)}/`.replace(/^\/\/$/, "/");
      // Set first: if set_value reports a change too, it finds nothing new.
      view.query = value;
      view.input.set_value(value);
    }
  }
  view.query = value;
  view.index = 0;
  view.scroll.scroll_to_item(0);
  const path = pathQuery(value);
  if (path && path.dir !== view.listed) list(view, path.dir, cx);
  cx.notify();
}

// Asks the machine what is inside the folder a typed path names.
function list(view, dir, cx) {
  const machine = view.machine;
  view.listed = dir;
  view.listing = null;
  cx.spawn(async cx => {
    let listing;
    try {
      const result = await exec("sh", ["-c", LIST, "sh", dir], { on: machine, timeout: 6000 });
      listing = result.code === 0 ? parseList(result.stdout) : { missing: true };
    } catch { listing = { missing: true }; }
    // The person may have typed on into another folder, or moved to another machine, meanwhile.
    if (view.listed !== dir || view.machine !== machine) return;
    view.listing = listing;
    view.home ??= listing.home ?? null;
    cx.notify();
  });
}

// The folders on show, and the one picked with where a session there would open.
function current(view) {
  const path = pathQuery(view.query);
  const folders = path
    ? (view.listing?.missing ? [] : insideFolders(view.listing, path.leaf))
    : searchFolders(knownFolders({
      machine: view.machine, chosen: view.chosen, focused: focused(), spaces: spaces(), panes: panes(),
      recent: shared(RECENT_KEY)?.[view.key] ?? [], scanned: view.scanned?.folders ?? [], home: view.home,
    }), view.query, view.home);
  const index = Math.min(view.index, Math.max(0, folders.length - 1));
  const folder = folders[index] ?? null;
  const { match, fallback } = placement(folder?.path, view.machine, spaces(), panes(), focused());
  const asked = view.space ? spaces().find(space => space.id === view.space) ?? null : null;
  const tabSpace = asked ?? match ?? fallback;
  const where = !tabSpace ? "space" : view.where ?? (asked || match ? "tab" : "space");
  return { path, folders, index, folder, tabSpace, where };
}

// The programs on offer, in the person's order, without the ones put away. Null is a shell.
function offered(view) {
  return arrange(view.choices, shared(PROGRAMS_KEY)).shown;
}

// What Enter starts: the program last started on this machine, else a shell.
function preferred(view) {
  const last = shared(LAST_KEY)?.[view.key];
  return last && last !== "shell" ? offered(view).find(agent => agent?.key === last) ?? null : null;
}

// The program ⌥↑↓ moved to, else the preferred one. Null is a shell.
function highlighted(view) {
  if (view.program === "shell") return null;
  return offered(view).find(agent => agent?.key === view.program) ?? preferred(view);
}

// The program Enter starts, scrolled into the few rows the list shows: it may be the seventh.
function reveal(view) {
  view.programScroll.scroll_to_item(Math.max(0, offered(view).indexOf(highlighted(view))));
}

function cycle(view, by) {
  const programs = offered(view);
  const at = programs.indexOf(highlighted(view));
  const next = programs[(Math.max(0, at) + by + programs.length) % programs.length];
  view.program = next?.key ?? "shell";
  view.programScroll?.scroll_to_item(programs.indexOf(next));
}

function start(view, program) {
  const { folder, where, tabSpace } = current(view);
  if (!folder) return;
  const action = newSessionAction(view.machine, machines(), spaces(), focused(), program,
    { folder: folder.path === "~" ? null : folder.path, space: where === "tab" ? tabSpace.id : null });
  if (!action) return;
  if (folder.path !== "~") setShared(RECENT_KEY, { ...shared(RECENT_KEY), [view.key]: remember(shared(RECENT_KEY)?.[view.key], folder.path) });
  setShared(LAST_KEY, { ...shared(LAST_KEY), [view.key]: program?.key ?? "shell" });
  closeOverlay(props().overlay);
  run(action.name, action.args);
}

// The system's picker belongs to this computer and outlives a popup: the sidebar opens it,
// then this launcher again with the folder picked.
function browse() {
  closeOverlay(props().overlay);
  run("agent-sidebar.browse");
}

function move(view, by, count) {
  if (!count) return;
  view.index = (Math.min(view.index, count - 1) + by + count) % count;
  view.scroll.scroll_to_item(view.positions?.get(view.index) ?? view.index);
}

function onKey(view, e, cx) {
  if (view.mode !== "pick") return onEditorKey(view, e, cx);
  const { folders } = current(view);
  const programs = offered(view);
  // ⌥1–9: Herdr's own keys take ⌘ and ⌃ with digits (tabs and spaces). On macOS ⌥ types
  // another character (⌥1 is ¡), so the digit comes from the keystroke, which names the key.
  const pick = e.modifiers?.alt && !e.modifiers.platform && !e.modifiers.control
    && (/^[1-9]$/.exec(e.key ?? "") || /(?:^|-)([1-9])$/.exec(e.keystroke ?? "")?.slice(1));
  const arrow = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
  if (arrow && e.modifiers?.alt) cycle(view, arrow);
  else if (arrow) move(view, arrow, folders.length);
  else if (e.key === "tab") cycleMachine(view, e.modifiers?.shift ? -1 : 1, cx);
  else if (pick && Number(pick[0]) <= programs.length) start(view, programs[Number(pick[0]) - 1]);
  else if (e.keystroke === "cmd-o" && view.machine == null) browse();
  else if (e.keystroke === editKey()) arrangePrograms(view);
  else return;
  cx.stop_propagation();
  cx.notify();
}

// -- arranging the programs ---------------------------------------------------------------------

// The editor's rows: what is offered, in order; the way to add one; what was put away; and what
// was added by hand but is not on this machine, which would otherwise be nowhere to be found.
function editorRows(view) {
  const { shown, hidden: away } = arrange(view.choices, shared(PROGRAMS_KEY));
  const own = view.file?.own ?? [];
  const missing = (view.all ?? []).filter(agent => !agent.installed && own.includes(agent.key));
  return [
    ...shown.map(program => ({ kind: "shown", program })), { kind: "add" },
    ...away.map(program => ({ kind: "hidden", program })), ...missing.map(program => ({ kind: "missing", program })),
  ];
}

function arrangePrograms(view) {
  view.mode = "programs";
  // On the program Enter would have started, so arranging starts from where the eye was.
  view.row = Math.max(0, offered(view).indexOf(highlighted(view)));
  view.input.blur?.();
  view.handle.focus();
}

function leaveEditor(view) {
  closeForm(view);
  view.mode = "pick";
  view.input.focus();
}

const keyOf = program => program?.key ?? SHELL;

// Carry the selected program up or down the list.
function carry(view, by) {
  const row = editorRows(view)[view.row];
  if (row?.kind !== "shown") return;
  const key = keyOf(row.program);
  setShared(PROGRAMS_KEY, moved(view.choices, shared(PROGRAMS_KEY), key, by));
  view.row = offered(view).findIndex(program => keyOf(program) === key);
  view.editorScroll?.scroll_to_item(view.row);
}

// Put the selected program away, or bring it back.
function putAway(view, row) {
  if (!row?.program || row.kind === "missing") return;
  setShared(PROGRAMS_KEY, hidden(view.choices, shared(PROGRAMS_KEY), row.program.key, row.kind === "shown"));
  if (view.program === row.program.key) view.program = null;
  view.row = Math.min(view.row, editorRows(view).length - 1);
}

function openForm(view, program) {
  const field = (placeholder, value) => {
    const input = InputState.new({ placeholder, value });
    input.set_value(value);
    input.on("change", (_e, cx) => { if (view.form) view.form.error = ""; cx.notify(); });
    input.on("submit", (_e, cx) => save(view, cx));
    return input;
  };
  view.form = {
    key: program?.key ?? null,
    // One programs.json starts in its own way can be deleted: the entry goes, and one of
    // Herdr's own is back to how Herdr starts it.
    own: Boolean(program) && (view.file?.own ?? []).includes(program.key),
    was: program ?? null,
    name: field("agp", program?.name ?? ""),
    command: field("The command to run. Empty runs the name", program ? joinCommand(program.run) : ""),
    // undefined: its look is left as it is (a new one's is read off its command). null: none.
    look: undefined,
    error: "",
    busy: false,
    field: program ? 1 : 0,
  };
  view.mode = "form";
  focusField(view);
}

function focusField(view) {
  const form = view.form;
  if (form) (form.field === 0 ? form.name : form.command).focus();
}

function closeForm(view) {
  view.form?.name.release?.();
  view.form?.command.release?.();
  view.form = null;
}

// The programs a new one can look like: each icon once.
function looks(view) {
  const seen = new Set();
  return (view.all ?? []).filter(agent => agent.icon && !seen.has(agent.icon) && seen.add(agent.icon));
}

// The look the form would save: the one picked, else for a new program the look of the
// program its command starts. undefined: leave the entry's look alone.
function lookFor(view, argv) {
  const form = view.form;
  if (form.look === null) return null;
  if (form.look !== undefined) return (view.all ?? []).find(agent => agent.key === form.look) ?? null;
  return form.key ? undefined : likeOf(argv, view.all ?? []);
}

function cycleLook(view, by) {
  const form = view.form;
  const keys = [null, ...looks(view).map(agent => agent.key)];
  const now = lookFor(view, splitCommand(form.command.value() || form.name.value()) ?? []);
  const at = Math.max(0, keys.indexOf(now === undefined ? (form.was?.icon ? looks(view).find(agent => agent.icon === form.was.icon)?.key ?? null : null) : now?.key ?? null));
  form.look = keys[(at + by + keys.length) % keys.length];
}

const wait = (cx, ms) => cx.sleep ? cx.sleep(ms) : Promise.resolve();

// programs.json rewritten: read, changed, and written only if nobody else wrote meanwhile.
async function rewrite(change) {
  const before = await readTextFile(programsPath());
  await writeTextFile(programsPath(), change(before), before);
}

// The agents again, after programs.json changed. Herdr reads the file a moment after it is
// written, so ask until the answer shows the change (`until`), a few times at most.
async function reload(view, cx, until) {
  const machine = view.machine;
  const key = view.key;
  for (let attempt = 0; attempt < 8; attempt++) {
    let all = null;
    try { all = await knownAgents({ on: machine }); } catch { /* Asked again below. */ }
    if (all) {
      setShared(AGENTS_KEY, { ...shared(AGENTS_KEY), [key]: all });
      if (view.machine === machine) { view.all = all; view.choices = all.filter(agent => agent.installed); view.failed = false; }
      if (!until || until(all)) break;
    }
    await wait(cx, 250);
  }
  await readFile(view);
}

function save(view, cx) {
  const form = view.form;
  if (!form || form.busy) return;
  const taken = (view.all ?? []).map(agent => agent.key);
  const answer = checked({ name: form.name.value(), command: form.command.value() }, taken, form.key);
  if (answer.error) { form.error = answer.error; cx.notify(); return; }
  const look = lookFor(view, answer.run);
  const fields = {
    name: answer.name, run: answer.run,
    ...(look === undefined ? {} : { icon: undefined, tint: undefined, tile: undefined, color: undefined, ...lookOf(look) }),
  };
  form.busy = true;
  cx.notify();
  cx.spawn(async cx => {
    try { await rewrite(text => withProgram(text, answer.key, fields)); }
    catch (error) {
      form.busy = false;
      form.error = `Could not write programs.json: ${String(error?.message ?? error).split("\n")[0]}`;
      cx.notify();
      return;
    }
    // Saving one that was put away brings it back: it was asked for by name.
    const prefs = shared(PROGRAMS_KEY);
    if (prefs?.hidden?.includes(answer.key)) setShared(PROGRAMS_KEY, hidden(view.choices, prefs, answer.key, false));
    const command = joinCommand(answer.run);
    await reload(view, cx, all => all.some(agent => agent.key === answer.key && joinCommand(agent.run) === command));
    if (view.form === form) {
      closeForm(view);
      view.mode = "programs";
      view.handle.focus();
    }
    const at = editorRows(view).findIndex(row => row.program?.key === answer.key);
    if (at >= 0) view.row = at;
    cx.notify();
  });
}

function remove(view, cx) {
  const form = view.form;
  if (!form?.own || form.busy) return;
  const key = form.key;
  form.busy = true;
  cx.notify();
  cx.spawn(async cx => {
    try { await rewrite(text => withoutProgram(text, key)); }
    catch (error) {
      form.busy = false;
      form.error = `Could not write programs.json: ${String(error?.message ?? error).split("\n")[0]}`;
      cx.notify();
      return;
    }
    await wait(cx, 250);
    await reload(view, cx);
    // Gone for good: nothing of it is left in the order. One of Herdr's own is only reset.
    if (!(view.all ?? []).some(agent => agent.key === key)) setShared(PROGRAMS_KEY, forgotten(shared(PROGRAMS_KEY), key));
    if (view.form === form) {
      closeForm(view);
      view.mode = "programs";
      view.handle.focus();
    }
    view.row = Math.min(view.row, editorRows(view).length - 1);
    cx.notify();
  });
}

// Enter on a row: write a new one, change this one, or bring a hidden one back.
function act(view, row) {
  if (!row) return;
  if (row.kind === "add") openForm(view, null);
  else if (row.kind === "hidden") putAway(view, row);
  else if (row.program) openForm(view, row.program);
}

function back(view) {
  if (view.mode === "form") { closeForm(view); view.mode = "programs"; view.handle.focus(); }
  else if (view.mode === "programs") leaveEditor(view);
}

function onEditorKey(view, e, cx) {
  if (view.mode === "form") {
    // The fields take what is typed; Enter saves from either (their submit).
    if (e.key === "escape") back(view);
    else if (e.key === "tab") { view.form.field = 1 - view.form.field; focusField(view); }
    else if ((e.key === "down" || e.key === "up") && e.modifiers?.alt) cycleLook(view, e.key === "down" ? 1 : -1);
    else return;
    cx.stop_propagation();
    cx.notify();
    return;
  }
  const rows = editorRows(view);
  const at = Math.min(view.row, rows.length - 1);
  const row = rows[at];
  const arrow = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
  if (arrow && (e.modifiers?.alt || e.modifiers?.shift)) carry(view, arrow);
  else if (arrow) { view.row = (at + arrow + rows.length) % rows.length; view.editorScroll?.scroll_to_item(view.positions?.get(view.row) ?? view.row); }
  else if (e.key === "enter") act(view, row);
  else if (e.key === "backspace" || e.key === "delete") putAway(view, row);
  else if (e.key === "escape" || e.keystroke === editKey()) back(view);
  else if (e.key === "n" || e.key === "+" || e.key === "a") openForm(view, null);
  else return;
  cx.stop_propagation();
  cx.notify();
}

// ⇥ and ⌥↑↓ arrive as actions (the keymap takes them before on_key_down): what each means
// depends on where the launcher is.
function onAction(view, action, cx) {
  const by = action === NEXT_MACHINE || action === NEXT_PROGRAM ? 1 : -1;
  if (action === BACK) back(view);
  else if (action === NEXT_MACHINE || action === PREV_MACHINE) {
    if (view.mode === "pick") cycleMachine(view, by, cx);
    else if (view.mode === "form") { view.form.field = 1 - view.form.field; focusField(view); }
  } else if (view.mode === "pick") cycle(view, by);
  else if (view.mode === "programs") carry(view, by);
  else cycleLook(view, by);
  cx.stop_propagation();
  cx.notify();
}

export function renderLauncher(view) {
  const t = theme();
  if (view.mode !== "pick") return frame(view, t, EDITOR, view.mode === "form" ? formBody(view, t) : editorBody(view, t));
  const available = machines().some(host => (host.name ?? null) === view.machine && host.layout === "ready");
  const { path, folders, index, folder, tabSpace, where } = current(view);
  const remote = view.machine != null;
  const programs = offered(view);
  const own = view.file?.own ?? [];
  const usual = highlighted(view)?.key ?? null;
  const can = available && Boolean(folder);

  // Folders, under a heading per group while nothing is typed.
  const list = [];
  view.positions = new Map();
  const heading = text => list.push(div().h(24).flex_none().px(8).pt(6).text_size(10.5).font_medium().text_color(t.dim).child(text));
  let group = null;
  folders.forEach((entry, i) => {
    const label = path ? `${GROUPS.inside} ${tilde(view.listing?.dir ?? path.dir, view.home)}` : view.query.trim() ? null : GROUPS[entry.group];
    if (label && label !== group) heading(label);
    group = label;
    view.positions.set(i, list.length);
    list.push(folderRow(view, t, entry, i, i === index));
  });
  if (!folders.length) {
    const why = path ? (view.listing?.missing ? `No folder ${path.dir} on ${view.machine ?? "Local"}` : view.listing ? "No folder starts with that" : "Looking…")
      : "No folder matches. Type a path that starts with / or ~";
    list.push(div().px(8).py(10).text_size(11.5).text_color(t.muted).child(why));
  }

  const programRow = (program, i) => {
    const id = program ? `launch-${program.key}` : "launch-shell";
    const name = program ? program.name : "Shell";
    const icon = programIcon(t, program, 15);
    const on = (program?.key ?? null) === usual;
    const hint = on ? "↵" : i < 9 ? `⌥${i + 1}` : "";
    // One started in the person's own way says how, unless its name already does.
    const command = program && own.includes(program.key) ? joinCommand(program.run) : "";
    return h_flex().id(id).h(ROW).flex_none().px(8).gap(9).rounded(6).items_center()
      .role("button").aria_selected(on).accessibility_label(`Start ${name} in ${folder ? tilde(folder.path, view.home) : "no folder"} on ${view.machine ?? "Local"}`)
      .text_color(can ? t.foreground : t.muted)
      .when(on, el => el.bg(t.selected))
      .when(can && !on, el => el.hover(s => s.bg(t.hover)))
      .when(can, el => el.cursor_pointer())
      .on_click(() => start(view, program))
      .child(icon).child(div().flex_none().max_w(200).truncate().child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(command && command !== name.toLowerCase() ? command : ""))
      .when(Boolean(hint), el => el.child(div().flex_none().px(5).h(18).rounded(4).flex().items_center()
        .text_size(10).text_color(t.dim).when(hint === "↵", k => k.bg(t.raised).text_color(t.muted)).child(hint)));
  };
  const notice = !available ? "Host unavailable" : view.loading ? "Checking installed agents…"
    : view.failed ? "Could not check agents. A shell still starts." : !view.choices.length ? "No agents installed on this host" : "";
  const shown = Math.min(programs.length, PROGRAMS_SHOWN);

  return frame(view, t, "SessionLauncher", [
    header(view, t, remote),
    searchBox(view, t),
    v_flex().id("launcher-folders").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.scroll)
      .role("list_box").accessibility_label("Folders").children(list),
    div().h(1).flex_none().bg(t.border),
    h_flex().h(26).flex_none().px(4).gap(6).items_center()
      .child(div().flex_none().text_size(11).text_color(t.muted).child("Start in"))
      .child(div().min_w(0).truncate().font_medium().text_color(folder ? t.foreground : t.dim)
        .child(folder ? basename(tilde(folder.path, view.home)) : "no folder"))
      .child(div().flex_1())
      .child(whereControl(view, t, tabSpace, where))
      .child(iconButton(t, "launcher-edit", "pencil", `Arrange, add or hide programs (${editKeyLabel()})`, () => arrangePrograms(view))),
    v_flex().id("launcher-programs").h(shown * ROW).flex_none().min_h(0).overflow_y_scrollbar().track_scroll(view.programScroll)
      .role("list_box").accessibility_label("Programs").children(programs.map(programRow)),
    notice ? div().px(8).text_size(11).text_color(t.muted).child(notice) : null,
    hints(t, [hosts(view).length > 1 && "⇥ machine", "↑↓ folder", "⌥↑↓ program", "↵ start", `${editKeyLabel()} programs`]),
  ]);
}

// The popup itself, whatever it is showing: its size, its keys, its children.
function frame(view, t, context, children) {
  const act = action => (_e, cx) => onAction(view, action, cx);
  return v_flex().id("session-launcher").w_full().h(LAUNCHER.height).min_h(0).p(8).gap(6).bg(t.popover).text_size(12.5)
    .track_focus(view.handle).key_context(context).on_key_down((e, cx) => onKey(view, e, cx))
    .on_action(NEXT_MACHINE, act(NEXT_MACHINE)).on_action(PREV_MACHINE, act(PREV_MACHINE))
    .on_action(NEXT_PROGRAM, act(NEXT_PROGRAM)).on_action(PREV_PROGRAM, act(PREV_PROGRAM)).on_action(BACK, act(BACK))
    .children(children.filter(Boolean));
}

const hints = (t, words) => h_flex().h(18).flex_none().px(4).gap(10).items_center().text_size(10).text_color(t.dim)
  .children(words.filter(Boolean).map(word => div().flex_none().child(word)));

// A small square button with a glyph, or with a character when `icon` is not a file's name.
function iconButton(t, id, icon, tip, action, { danger = false } = {}) {
  const drawn = /^[a-z-]+$/.test(icon) ? glyph(icon, 12) : div().text_size(icon === "‹" ? 16 : 11).child(icon);
  return div().id(id).size(22).flex_none().rounded(4).flex().items_center().justify_center()
    .role("button").accessibility_label(tip).tooltip(tip)
    .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(danger ? t.blocked : t.foreground))
    .on_click((_e, cx) => { cx?.stop_propagation(); action(cx); cx?.notify(); }).child(drawn);
}

// A program's block icon (blocks/, see blockFile), `size` high; else its own icon. null is the shell.
function programIcon(t, program, size = 15) {
  const block = blockOf(program);
  if (block) return image(`${ART}${blockFile(block)}`).w(Math.round(size * BLOCK_RATIO)).h(size).flex_none();
  return !program ? svg("icons/shell.svg").size(size).flex_none().text_color(t.muted)
    : !program.icon ? glyph("agent", size).text_color(t.muted)
      : program.tint ? svg(program.icon).size(size).flex_none().text_color(t.foreground) : image(program.icon).size(size).flex_none();
}

// The title of a screen behind the picker, with the way back.
function backHeader(view, t, title, note) {
  return h_flex().h(26).flex_none().px(2).gap(6).items_center()
    .child(iconButton(t, "launcher-back", "‹", "Back (Esc)", () => back(view)))
    .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(title))
    .child(div().flex_1())
    .child(div().flex_none().text_size(10.5).text_color(t.dim).child(note));
}

// The programs, to arrange: each with what can be done to it, then the ones put away.
function editorBody(view, t) {
  const rows = editorRows(view);
  const at = Math.min(view.row, rows.length - 1);
  const own = view.file?.own ?? [];
  const last = rows.filter(row => row.kind === "shown").length - 1;
  view.positions = new Map();
  const list = [];
  const heading = text => list.push(div().h(24).flex_none().px(8).pt(6).text_size(10.5).font_medium().text_color(t.dim).child(text));
  let group = "shown";
  rows.forEach((row, i) => {
    if (row.kind !== group && row.kind !== "add") heading(row.kind === "hidden" ? "Hidden" : `Not found on ${view.machine ?? "this computer"}`);
    if (row.kind !== "add") group = row.kind;
    view.positions.set(i, list.length);
    const on = i === at;
    const select = el => el.h(ROW).flex_none().min_w(0).px(8).gap(9).rounded(6).items_center()
      .role("list_box_option").aria_selected(on).cursor_pointer()
      .when(on, e => e.bg(t.selected)).when(!on, e => e.hover(s => s.bg(t.hover)))
      .on_click((e, cx) => { view.row = i; if (e?.click_count >= 2 || row.kind === "add") act(view, row); cx?.notify(); });
    if (row.kind === "add") {
      list.push(select(h_flex().id("program-add")).accessibility_label("Add a program")
        .child(glyph("plus", 13).text_color(t.accent)).child(div().flex_1().text_color(t.accent).child("Add a program…"))
        .child(div().flex_none().text_size(10).text_color(t.dim).child("N")));
      return;
    }
    const program = row.program;
    const key = keyOf(program);
    const name = program ? program.name : "Shell";
    const command = program && own.includes(program.key) ? joinCommand(program.run) : "";
    const faded = row.kind !== "shown";
    list.push(select(h_flex().id(`program-${key}`)).accessibility_label(`${name}${faded ? `, ${row.kind}` : `, ${i + 1} of ${last + 1}`}`)
      .child(programIcon(t, program))
      .child(div().flex_none().max_w(170).truncate().text_color(faded ? t.muted : t.foreground).when(on, el => el.font_medium()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(command && command !== name.toLowerCase() ? command : ""))
      .when(row.kind === "shown", el => el
        .child(i > 0 ? iconButton(t, `program-up-${key}`, "↑", "Move up (⌥↑)", () => { view.row = i; carry(view, -1); }) : div().size(22).flex_none())
        .child(i < last ? iconButton(t, `program-down-${key}`, "↓", "Move down (⌥↓)", () => { view.row = i; carry(view, 1); }) : div().size(22).flex_none()))
      .when(Boolean(program), el => el.child(iconButton(t, `program-edit-${key}`, "pencil", own.includes(key) ? "Change it (↵)" : "Change how it starts (↵)", () => { view.row = i; openForm(view, program); })))
      .when(row.kind === "shown" && Boolean(program), el => el.child(iconButton(t, `program-hide-${key}`, "x", "Hide it (⌫)", () => putAway(view, row))))
      .when(row.kind === "hidden", el => el.child(iconButton(t, `program-show-${key}`, "plus", "Show it again (↵)", () => putAway(view, row)))));
  });
  return [
    backHeader(view, t, "Programs", "Done: Esc"),
    div().px(8).flex_none().text_size(11).text_color(t.muted).child("What a new session can start, in the order shown."),
    v_flex().id("launcher-editor").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.editorScroll)
      .role("list_box").accessibility_label("Programs").children(list),
    hints(t, ["↑↓ select", "⌥↑↓ move", "⌫ hide", "↵ change", "N new", "esc done"]),
  ];
}

// One program, written: its name, the command that starts it, and whose icon it wears.
function formBody(view, t) {
  const form = view.form;
  const argv = splitCommand(form.command.value().trim() || form.name.value().trim()) ?? [];
  const picked = lookFor(view, argv);
  const look = picked === undefined ? form.was : picked;
  const name = form.name.value().trim();
  const field = (id, label, state, note) => v_flex().flex_none().gap(3)
    .child(div().px(2).text_size(10.5).font_medium().text_color(t.dim).child(label))
    .child(h_flex().id(id).h(30).flex_none().px(9).rounded(7).bg(t.background).border(1).border_color(t.border).items_center()
      .child(Input.new(state).accessibility_label(label).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground)))
    .when(Boolean(note), el => el.child(div().px(2).text_size(10.5).text_color(t.dim).child(note)));
  const lookChip = (id, program) => {
    const on = (program?.key ?? null) === (look?.key ?? null) || (!program && !look?.icon) || (Boolean(program) && program.icon === look?.icon);
    return div().id(id).size(26).flex_none().rounded(6).flex().items_center().justify_center()
      .role("button").aria_selected(on).accessibility_label(program ? `The icon of ${program.name}` : "No icon").tooltip(program ? program.name : "No icon")
      .cursor_pointer().when(on, el => el.bg(t.selected).border(1).border_color(t.input)).when(!on, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { form.look = program?.key ?? null; cx?.notify(); })
      .child(program ? programIcon(t, program, 15) : glyph("agent", 15).text_color(t.muted));
  };
  const button = (id, label, action, { primary = false, danger = false } = {}) => div().id(id).h(26).px(10).flex_none().rounded(6).flex().items_center()
    .role("button").accessibility_label(label).cursor_pointer().text_size(11.5)
    .text_color(primary ? t.solid_foreground : danger ? t.blocked : t.foreground)
    .bg(primary ? t.solid : t.raised).hover(s => s.bg(primary ? t.accent : t.hover))
    .on_click((_e, cx) => { cx?.stop_propagation(); action(cx); cx?.notify(); }).child(label);
  const starts = argv.length ? joinCommand(argv) : "";
  return [
    backHeader(view, t, form.key ? `Change ${form.was?.name ?? form.key}` : "Add a program", form.busy ? "Saving…" : ""),
    field("program-name", "Name", form.name, "What the list calls it."),
    field("program-command", "Command", form.command, "As you would type it in a terminal: a program or a shell function, with its arguments."),
    v_flex().flex_none().gap(3)
      .child(div().px(2).text_size(10.5).font_medium().text_color(t.dim).child("Icon"))
      .child(h_flex().id("program-looks").flex_none().flex_wrap().gap(3).children([lookChip("look-none", null), ...looks(view).map(program => lookChip(`look-${program.key}`, program))])),
    div().h(1).flex_none().bg(t.border),
    h_flex().id("program-preview").h(ROW).flex_none().px(8).gap(9).rounded(6).items_center().bg(t.background)
      .child(programIcon(t, look?.icon ? look : { icon: null }))
      .child(div().flex_none().max_w(160).truncate().text_color(name ? t.foreground : t.dim).child(name || "its name"))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(starts ? `runs ${starts}` : "")),
    form.error ? div().id("program-error").px(8).flex_none().text_size(11).text_color(t.blocked).child(form.error) : null,
    div().flex_1(),
    h_flex().flex_none().gap(6).items_center()
      // The entry goes from programs.json: one added by hand is gone, one of Herdr's own is
      // back to how Herdr starts it.
      .when(form.own, el => el.child(button("program-delete", "Delete", cx => remove(view, cx), { danger: true })
        .tooltip("Take it out of programs.json. One of Herdr's own goes back to how Herdr starts it.")))
      .child(div().flex_1())
      .child(button("program-cancel", "Cancel", () => back(view)))
      .child(button("program-save", form.key ? "Save" : "Add", cx => save(view, cx), { primary: true })),
    hints(t, ["⇥ next field", "⌥↑↓ icon", "↵ save", "esc back"]),
  ];
}

// The machine it starts on. With more than one, each is a tab to click (or ⇥ to).
function header(view, t, remote) {
  const all = hosts(view);
  if (all.length < 2) return h_flex().h(26).px(4).gap(8).items_center()
    .child(glyph(remote ? "server" : "computer", 15).text_color(remote ? t.ansi4 : t.accent))
    .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(view.machine ?? "Local"))
    .when(remote, el => el.child(glyph("globe", 12).text_color(t.ansi4)))
    .child(div().flex_1())
    .child(div().text_size(10.5).text_color(t.dim).child("New session"));
  const chip = host => {
    const name = host.name ?? null;
    const on = name === view.machine;
    const ready = host.layout === "ready";
    const label = name ?? "Local";
    const tint = name == null ? t.accent : t.ansi4;
    return h_flex().id(`machine-${name ?? "local"}`).h(22).min_w(0).px(7).gap(6).rounded(5).items_center()
      .role("tab").aria_selected(on).accessibility_label(`New session on ${label}`).tooltip(ready ? label : `${label} · unavailable`)
      .text_size(11.5).text_color(on ? t.foreground : t.muted)
      .when(on, el => el.bg(t.selected).font_semibold())
      .when(!on && ready, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
        switchMachine(view, name, cx);
        cx.notify();
      }))
      .child(glyph(name == null ? "computer" : "server", 13).text_color(on && ready ? tint : t.muted))
      .child(div().min_w(0).truncate().child(label));
  };
  return h_flex().h(26).flex_none().min_w(0).gap(4).items_center()
    .child(h_flex().id("launcher-machines").min_w(0).p(2).gap(2).rounded(7).bg(t.background).border(1).border_color(t.border)
      .role("tab_list").accessibility_label("Machine").children(all.map(chip)))
    .child(div().flex_1())
    // Four machines and the words do not both fit: the machines are what is read.
    .when(all.length < 4, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("New session")));
}

function folderRow(view, t, entry, i, on) {
  const shown = tilde(entry.path, view.home);
  const name = shown === "~" ? "Home" : basename(shown);
  const parent = shown === "~" || shown === "/" ? shown : shown.slice(0, Math.max(1, shown.length - basename(shown).length - 1));
  return h_flex().id(`folder-${i}`).h(ROW).flex_none().min_w(0).px(8).gap(8).rounded(6).items_center()
    .role("list_box_option").aria_selected(on).accessibility_label(`${shown}${entry.tag ? `, ${entry.tag}` : ""}`)
    .cursor_pointer().tooltip(shown)
    .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
    .on_click((e, cx) => {
      view.index = i;
      // A double click starts what Enter would.
      if (e?.click_count >= 2) start(view, highlighted(view));
      cx?.notify();
    })
    .child(glyph(entry.tag === "This folder" ? "folder-open" : "folder", 14).text_color(on ? t.foreground : t.muted))
    .child(div().flex_none().max_w(170).truncate().text_color(t.foreground).when(on, el => el.font_medium()).child(name))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(name === shown ? "" : parent))
    .when(Boolean(entry.tag), el => el.child(div().flex_none().max_w(110).truncate().text_size(10).text_color(t.dim).child(entry.tag)));
}

function searchBox(view, t) {
  const button = (id, icon, tip, action) => div().id(id).size(22).flex_none().rounded(4).flex().items_center().justify_center()
    .role("button").accessibility_label(tip).tooltip(tip)
    .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => { cx?.stop_propagation(); action(cx); }).child(glyph(icon, 13));
  return h_flex().h(32).flex_none().pl(9).pr(4).gap(7).rounded(7).bg(t.background).border(1).border_color(t.border).items_center()
    .child(glyph("search", 13).text_color(t.muted))
    .child(Input.new(view.input).accessibility_label("Search folders or type a path").flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
    .when(Boolean(view.query), el => el.child(button("launcher-clear", "x", "Clear", cx => {
      view.input.set_value("");
      typed(view, "", cx);
    })))
    .when(view.machine == null, el => el.child(button("launcher-browse", "folder-open", "Choose a folder… (⌘O)", () => browse())));
}

// A tab in a space there, or a space of its own. Without a space there, only a space.
function whereControl(view, t, tabSpace, where) {
  if (!tabSpace) return div().text_size(10.5).text_color(t.dim).child("New space");
  const chip = (id, label, tip, value) => div().id(id).h(20).px(7).max_w(150).rounded(4).flex().items_center()
    .role("button").aria_selected(where === value).accessibility_label(tip).tooltip(tip)
    .cursor_pointer().text_size(10.5).truncate()
    .text_color(where === value ? t.foreground : t.muted)
    .when(where === value, el => el.bg(t.selected)).when(where !== value, el => el.hover(s => s.bg(t.hover)))
    .on_click((_e, cx) => { view.where = value; cx?.notify(); })
    .child(label);
  return h_flex().flex_none().p(2).gap(2).rounded(6).bg(t.background).border(1).border_color(t.border)
    .child(chip("where-tab", `Tab in ${tabSpace.name}`, `A new tab in the space ${tabSpace.name}`, "tab"))
    .child(chip("where-space", "New space", "A new space of its own", "space"));
}
