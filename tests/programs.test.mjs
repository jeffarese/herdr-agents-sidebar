// The launcher's program list as the person arranged it, and programs.json as it is rewritten.
import test from "node:test";
import assert from "node:assert/strict";
import {
  arrange, moved, hidden, forgotten, slug, splitCommand, joinCommand, parsePrograms, ownKeys,
  withProgram, withoutProgram, lookOf, likeOf, checked,
} from "../mods/agent-sidebar/programs.js";

const agent = (key, more = {}) => ({ key, name: key, run: [key], installed: true, icon: null, ...more });
const choices = [agent("claude"), agent("codex"), agent("amp")];
const keys = list => list.map(program => program?.key ?? "shell");

test("with nothing arranged the shell leads and the agents follow as Herdr lists them", () => {
  assert.deepEqual(keys(arrange(choices, undefined).shown), ["shell", "claude", "codex", "amp"]);
  assert.deepEqual(arrange(choices, {}).hidden, []);
  assert.deepEqual(keys(arrange(choices, { order: "junk", hidden: 7 }).shown), ["shell", "claude", "codex", "amp"]);
});

test("the order names what comes first; a program it never saw follows, and one that is gone is passed over", () => {
  const prefs = { order: ["codex", "gone", "shell"] };
  assert.deepEqual(keys(arrange(choices, prefs).shown), ["codex", "shell", "claude", "amp"]);
});

test("a hidden program is off the list and kept under Hidden; the shell cannot be hidden", () => {
  const { shown, hidden: put } = arrange(choices, { hidden: ["codex", "shell", "never-installed"] });
  assert.deepEqual(keys(shown), ["shell", "claude", "amp"]);
  assert.deepEqual(keys(put), ["codex"]);
});

test("moving a program carries it one place and stops at the ends", () => {
  let prefs = moved(choices, {}, "claude", 1);
  assert.deepEqual(prefs.order, ["shell", "codex", "claude", "amp"]);
  prefs = moved(choices, prefs, "claude", -1);
  prefs = moved(choices, prefs, "claude", -1);
  assert.deepEqual(prefs.order, ["claude", "shell", "codex", "amp"]);
  assert.equal(moved(choices, prefs, "claude", -1), prefs); // already first
  assert.equal(moved(choices, prefs, "amp", 1), prefs); // already last
  assert.equal(moved(choices, prefs, "nope", 1), prefs);
  // The shell moves like any other.
  assert.deepEqual(moved(choices, {}, "shell", 2).order, ["claude", "codex", "shell", "amp"]);
});

test("moving skips over what is hidden", () => {
  const prefs = moved(choices, { hidden: ["codex"] }, "claude", 1);
  assert.deepEqual(prefs.order, ["shell", "amp", "claude"]);
  assert.deepEqual(keys(arrange(choices, prefs).shown), ["shell", "amp", "claude"]);
});

test("hiding puts a program away and showing brings it back last", () => {
  let prefs = hidden(choices, {}, "claude", true);
  assert.deepEqual(prefs.hidden, ["claude"]);
  assert.deepEqual(keys(arrange(choices, prefs).shown), ["shell", "codex", "amp"]);
  prefs = hidden(choices, prefs, "claude", true); // twice is once
  assert.deepEqual(prefs.hidden, ["claude"]);
  prefs = hidden(choices, prefs, "claude", false);
  assert.deepEqual(prefs.hidden, []);
  assert.deepEqual(keys(arrange(choices, prefs).shown), ["shell", "codex", "amp", "claude"]);
  assert.deepEqual(hidden(choices, {}, "shell", true), {});
});

test("a deleted program leaves the preferences", () => {
  assert.deepEqual(forgotten({ order: ["agp", "shell"], hidden: ["agp"] }, "agp"), { order: ["shell"], hidden: [] });
  assert.deepEqual(forgotten(undefined, "agp"), { order: [], hidden: [] });
});

test("a name becomes a key", () => {
  assert.equal(slug("agp"), "agp");
  assert.equal(slug("  Claude (Opus 4) "), "claude-opus-4");
  assert.equal(slug("Café"), "cafe");
  assert.equal(slug("!!!"), "");
});

test("a typed command is split the way a shell would, and printed back the same", () => {
  assert.deepEqual(splitCommand("agp"), ["agp"]);
  assert.deepEqual(splitCommand("  claude   --model opus "), ["claude", "--model", "opus"]);
  assert.deepEqual(splitCommand(`claude -p "review this" 'it''s'`), ["claude", "-p", "review this", "its"]);
  assert.deepEqual(splitCommand(`a "b \\" c" d\\ e ""`), ["a", 'b " c', "d e", ""]);
  assert.equal(splitCommand(`claude "open`), null);
  assert.deepEqual(splitCommand(""), []);
  for (const argv of [["agp"], ["claude", "--model", "opus 4"], ["sh", "-c", "it's $HOME"], ["~/bin/x", "a=b"]]) {
    assert.deepEqual(splitCommand(joinCommand(argv)), argv);
  }
  assert.equal(joinCommand(["claude", "--model", "opus"]), "claude --model opus");
});

const file = `{
  "programs": {
    "chrome": { "name": "Chrome", "icon": "icons/chrome.png", "tint": false, "match": ["chrome-pane"] },
    "freehand": { "name": "Freehand", "run": ["freehand"] }
  },
  "shells": ["xonsh"]
}`;

test("programs.json keeps everything it had when a program is added", () => {
  const next = JSON.parse(withProgram(file, "agp", { name: "agp", run: ["agp"] }));
  assert.deepEqual(next.programs.agp, { name: "agp", run: ["agp"] });
  assert.deepEqual(next.programs.chrome.match, ["chrome-pane"]);
  assert.deepEqual(next.shells, ["xonsh"]);
  assert.deepEqual(Object.keys(next.programs), ["chrome", "freehand", "agp"]);
});

test("changing a program lays the new fields over the old; undefined takes one out", () => {
  const next = JSON.parse(withProgram(file, "chrome", { run: ["chrome-pane"], tint: undefined }));
  assert.deepEqual(next.programs.chrome, { name: "Chrome", icon: "icons/chrome.png", match: ["chrome-pane"], run: ["chrome-pane"] });
});

test("a missing or empty file starts a table, and the text ends in a newline", () => {
  for (const empty of [null, "", "  \n"]) {
    const text = withProgram(empty, "agp", { name: "agp", run: ["agp"] });
    assert.deepEqual(JSON.parse(text), { programs: { agp: { name: "agp", run: ["agp"] } } });
    assert.ok(text.endsWith("}\n"));
  }
});

test("a file that is not a table of programs is never written over", () => {
  for (const bad of ["{", "[]", "7", `{"programs": []}`]) {
    assert.throws(() => withProgram(bad, "agp", { run: ["agp"] }));
    assert.throws(() => withoutProgram(bad, "agp"));
    assert.deepEqual(ownKeys(bad), []);
  }
});

test("deleting takes the entry and nothing else", () => {
  const next = JSON.parse(withoutProgram(file, "freehand"));
  assert.deepEqual(Object.keys(next.programs), ["chrome"]);
  assert.deepEqual(next.shells, ["xonsh"]);
  assert.deepEqual(JSON.parse(withoutProgram(file, "nope")), parsePrograms(file));
});

test("the programs with a run of their own are the ones added by hand", () => {
  assert.deepEqual(ownKeys(file), ["freehand"]);
  assert.deepEqual(ownKeys(null), []);
});

test("a new program borrows a look, and a command says whose it is", () => {
  const claude = agent("claude", { icon: "icons/claude.svg", tint: false, tile: "#d97757", color: null });
  assert.deepEqual(lookOf(claude), { icon: "icons/claude.svg", tint: false, tile: "#d97757" });
  assert.deepEqual(lookOf(agent("x")), {});
  assert.deepEqual(lookOf(null), {});
  const known = [claude, agent("cursor", { run: ["agent"] })];
  assert.equal(likeOf(["claude", "--model", "opus"], known), claude);
  assert.equal(likeOf(["/opt/bin/agent"], known).key, "cursor");
  assert.equal(likeOf(["agp"], known), null);
  assert.equal(likeOf([], known), null);
});

test("the form's answer is checked before it is written", () => {
  const taken = ["claude", "codex"];
  assert.deepEqual(checked({ name: " agp ", command: "" }, taken), { key: "agp", name: "agp", run: ["agp"] });
  assert.deepEqual(checked({ name: "Opus", command: "claude --model opus" }, taken), { key: "opus", name: "Opus", run: ["claude", "--model", "opus"] });
  assert.match(checked({ name: "", command: "agp" }, taken).error, /name/);
  assert.match(checked({ name: "x".repeat(41), command: "" }, taken).error, /40/);
  assert.match(checked({ name: "agp", command: `agp "` }, taken).error, /quote/);
  assert.match(checked({ name: "!!!", command: "agp" }, taken).error, /letter/);
  assert.match(checked({ name: "Claude", command: "claude" }, taken).error, /already/);
  assert.match(checked({ name: "Shell", command: "zsh" }, taken).error, /already/);
  // Changing one keeps its key, whatever it is renamed to.
  assert.deepEqual(checked({ name: "Claude (work)", command: "agp" }, taken, "claude"), { key: "claude", name: "Claude (work)", run: ["agp"] });
});
