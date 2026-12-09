import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROBE, KIND, STATS, machineKind, machineOs, parseStats, snapshotStats, flagsOf, codexRun, activityOf, elapsed, shellCommand, goalOf, parseProbe, probeArgs, workOf, probeTargets, signature } from "../mods/agent-sidebar/background.js";

// As ps prints a background command Claude Code started (captured from Claude Code 2.1.323).
const snapshot = command => `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1794566139050-qx5w1i.sh 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '${command.replaceAll("'", `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-151a-cwd`;
// An assistant record of the session itself, as Claude Code 2.1.326 writes it: the model and
// effort follow the message. A tool call's own input may hold the same keys.
const turn = (model, effort, input = {}) => JSON.stringify({ parentUuid: "a", isSidechain: false, message: { model, role: "assistant", content: [{ type: "text", text: "On it." }, { type: "tool_use", id: "toolu_1", name: "Agent", input }], usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 5 } }, requestedModel: model, type: "assistant", ...(effort ? { effort, perTurnEffort: effort } : {}) });
const goal = fields => JSON.stringify({ parentUuid: "a", isSidechain: false, type: "attachment", attachment: { type: "goal_status", ...fields } });
// Records of a sub-agent's transcript, as Claude Code 2.1.323 writes them.
const prompt = (text, timestamp) => JSON.stringify({ parentUuid: null, isSidechain: true, agentId: "x", type: "user", message: { role: "user", content: text }, timestamp });
const call = (name, stop = "tool_use") => JSON.stringify({ type: "assistant", message: { role: "assistant", stop_reason: stop, content: [{ type: "tool_use", id: "toolu_1", name, input: {} }] } });
const result = (text, extra = {}) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: text }] }, ...extra });

test("ps elapsed times read as seconds", () => {
  assert.deepEqual(["00:07", "16:02", "22:19:53", "3-01:00:00", "", "junk"].map(elapsed), [7, 962, 80393, 262800, 0, 0]);
});

test("the command Claude Code runs is unquoted from its eval word", () => {
  assert.equal(shellCommand(snapshot("npm test")), "npm test");
  assert.equal(shellCommand(snapshot("sleep 120 && echo 'it'\"'\"'s done'")), "sleep 120 && echo 'it'\"'\"'s done'");
  assert.equal(shellCommand(snapshot("printf 'a\n  b'")), "printf 'a b'");
  // As macOS's ps prints a newline.
  assert.equal(shellCommand(snapshot("npm run build\\012npm test")), "npm run build npm test");
  assert.equal(shellCommand("node   server.js"), "node server.js");
});

test("the last goal record decides, as Claude Code restores it", () => {
  assert.deepEqual(goalOf(goal({ met: false, sentinel: true, condition: " Ship the API " })), { condition: "Ship the API", check: "" });
  assert.deepEqual(goalOf(goal({ met: false, condition: "Ship", reason: "Tests still fail" })), { condition: "Ship", check: "Tests still fail" });
  // Met, failed, and cleared ("/goal clear" writes a met sentinel).
  for (const fields of [{ met: true, condition: "Ship", iterations: 2 }, { met: false, failed: true, condition: "Ship" }, { met: true, sentinel: true, condition: "Ship" }]) {
    assert.equal(goalOf(goal(fields)), null);
  }
  // A line cut short or still being written says nothing either way.
  assert.equal(goalOf(""), undefined);
  assert.equal(goalOf("{\"attachment\":{\"type\":\"goal_st"), undefined);
  assert.equal(goalOf(`ype":"goal_status","met":false,"condition":"Ship"}}`), undefined);
});

test("transcripts are read once in full, then only from where the last read stopped", () => {
  const first = parseProbe(`L 10 s1\nL 11 s2\nZ s1 500\nZ s2 900\nG s1 *\nG s2 *\nG s1 * ${goal({ met: false, sentinel: true, condition: "Ship" })}\n`);
  assert.deepEqual(first.goals.get("s1"), { condition: "Ship", check: "" });
  assert.equal(first.goals.get("s2"), null);
  assert.deepEqual(probeArgs([{ pid: 10 }, { pid: "x;rm" }], first.read), ["10", "s1=500", "s2=900"]);
  // Unchanged, and grown with no new goal record: the earlier answer stands.
  const second = parseProbe("L 10 s1\nL 11 s2\nZ s1 500\nZ s2 950\n", Date.now(), first.read);
  assert.deepEqual(second.goals.get("s1"), { condition: "Ship", check: "" });
  assert.equal(second.goals.get("s2"), null);
  // A record that can't be read changes nothing; a newer one wins; a met one ends the goal.
  const third = parseProbe(`Z s1 800\nZ s2 990\nG s1 + {"attachment":{"type":"goal_st\nG s2 + ${goal({ met: false, sentinel: true, condition: "Port" })}`, Date.now(), second.read);
  assert.deepEqual(third.goals.get("s1"), { condition: "Ship", check: "" });
  assert.equal(third.goals.get("s2").condition, "Port");
  const fourth = parseProbe(`Z s1 900\nZ s2 990\nG s1 + ${goal({ met: true, condition: "Ship" })}`, Date.now(), third.read);
  assert.equal(fourth.goals.get("s1"), null);
  assert.equal(fourth.goals.get("s2").condition, "Port");
  // Each transcript's project folder is sent back, so it isn't searched for again; only
  // a plain folder name is.
  const placed = parseProbe("L 10 s1 -Users-me-app\nL 11 s2 ..\nZ s1 500\nZ s2 900\n", Date.now(), first.read);
  assert.deepEqual(probeArgs([], placed.read), ["s1=500@-Users-me-app", "s2=900"]);
  // Read in full again (it shrank) and no record left: no goal. Gone files are forgotten.
  const fifth = parseProbe("Z s2 100\nG s2 *\n", Date.now(), fourth.read);
  assert.equal(fifth.goals.get("s2"), null);
  assert.deepEqual([...fifth.read.keys()], ["s2"]);
});

test("running sub-agents are listed by session; finished ones and quiet ones are not", () => {
  const meta = JSON.stringify({ agentType: "general-high", description: "Review  the\nrepo", requestShape: "background" });
  const first = parseProbe([
    "T s1 a1 5000", "T s1 a2 900", "T s2 a3 100",
    `M a1 ${meta}`, "M a2 {broken",
    "A a1 run", "A a2 done", "A a3 run",
    "B a1 2026-11-13T11:14:14.969Z", "B a3 not-a-date",
  ].join("\n"), Date.parse("2026-11-13T11:20:00Z"));
  assert.deepEqual(first.subagents.get("s1"), [{ id: "a1", type: "general-high", description: "Review the repo", background: true, started: Date.parse("2026-11-13T11:14:14.969Z") }]);
  assert.deepEqual(first.subagents.get("s2"), [{ id: "a3", type: "", description: "", background: false, started: Date.parse("2026-11-13T11:20:00Z") }]);
  assert.deepEqual(probeArgs([], first.read), ["a1=5000", "a2=900", "a3=100"]);
  // Unchanged files keep what was read; a changed one gets a new state; unlisted ones go.
  const second = parseProbe("T s1 a1 5000\nT s1 a2 1200\nA a2 run\n", Date.parse("2026-11-13T11:21:00Z"), first.read);
  assert.deepEqual(second.subagents.get("s1").map(sub => [sub.id, sub.description]), [["a1", "Review the repo"], ["a2", ""]]);
  assert.equal(second.subagents.has("s2"), false);
  assert.equal(second.read.has("a3"), false);
});

test("a wrapper's Claude Code session is found, and only its background shells count", () => {
  const now = 1_000_000;
  const probe = parseProbe([
    "P   900     1   1:00:00 agp",                  // the terminal's foreground: a wrapper
    "P   901   900   1:00:00 claude --session-id 5", // Claude Code under it
    `P   902   901     04:00 ${snapshot("npm test")}`,
    "P   903   902     04:00 node test.js",          // that command's own child
    `P   904   903     01:00 ${snapshot("nested")}`, // a shell inside it is the same task
    "P   905   901   1:00:00 node mcp-server.js",    // an MCP server is not background work
    `P   906   901     00:30 ${snapshot("sleep 300")}`,
    "P   950     1     10:00 claude",                // another terminal's agent, no session file
    `S 901 ${JSON.stringify({ pid: 901, sessionId: "5", status: "busy" })}`,
    "S 999 {not json",
    "L 901 5", "Z 5 10", "G 5 *",
    "T 5 a1 10", "A a1 run",
    "",
  ].join("\n"), now);
  const work = workOf([{ address: "t1", pid: "900" }, { address: "t2", pid: 950 }, { address: "t3", pid: 4242 }], probe);
  assert.deepEqual(work.get("t1").session, { status: "busy" });
  assert.deepEqual(work.get("t1").shells, [{ text: "npm test", started: now - 240000 }, { text: "sleep 300", started: now - 30000 }]);
  assert.deepEqual(work.get("t1").subagents.map(sub => sub.id), ["a1"]);
  assert.deepEqual(work.get("t2"), { at: now, session: null, goal: null, model: null, effort: null, context: null, activity: null, id: null, shells: [], subagents: [], codex: [] });
  assert.equal(work.has("t3"), false); // its process is gone
  // A reading's signature ignores times.
  assert.equal(signature(work), signature(workOf([{ address: "t1", pid: 900 }, { address: "t2", pid: 950 }], parseProbe("P 900 1 00:01 agp\nP 950 1 00:01 claude\nP 901 900 00:01 claude\n" +
    `P 902 901 00:09 ${snapshot("npm test")}\nP 906 901 00:01 ${snapshot("sleep 300")}\nS 901 {"status":"busy"}\nL 901 5\nZ 5 10\nT 5 a1 10\nA a1 run`))));
});

test("only available agents with a numeric process are probed, grouped by machine", () => {
  const rows = [
    { address: "t1", machine: null, kind: "agent", available: true, pid: 10 },
    { address: "work/t1", machine: "work", kind: "agent", available: true, pid: "20" },
    { address: "t2", machine: null, kind: "shell", available: true, pid: 30 },
    { address: "t3", machine: null, kind: "agent", available: false, pid: 40 },
    { address: "t4", machine: null, kind: "agent", available: true, pid: null },
  ];
  assert.deepEqual([...probeTargets(rows)], [[null, [{ address: "t1", pid: "10" }]], ["work", [{ address: "work/t1", pid: "20" }]]]);
});

// The probe script itself, in every POSIX shell this machine has.
// zsh only as sh, which is how it runs when it is a system's /bin/sh.
const shells = [["/bin/sh"], ["/bin/dash"], ["/bin/bash", "--posix"], ["/bin/zsh", "--emulate", "sh"]].filter(([path]) => existsSync(path));
for (const [shell, ...flags] of shells) {
  test(`the probe script reads sessions, shells, goals and sub-agents (${[shell, ...flags].join(" ")})`, async t => {
    const home = mkdtempSync(join(tmpdir(), "agent-sidebar-"));
    // A stand-in for Claude Code: a process whose child is a snapshot shell running a command.
    writeFileSync(join(home, "agent.sh"), `/bin/sh -c ": ${home}/shell-snapshots/snapshot-sh-1.sh && eval 'sleep 30' < /dev/null; :" & wait\n`);
    const agent = spawn("/bin/sh", [join(home, "agent.sh")], { stdio: "ignore", detached: true });
    t.after(() => { try { process.kill(-agent.pid, "SIGKILL"); } catch { /* gone */ } rmSync(home, { recursive: true, force: true }); });
    const project = join(home, "projects", "-work-app");
    const subagents = join(project, "abc-123", "subagents");
    mkdirSync(join(home, "sessions"));
    mkdirSync(subagents, { recursive: true });
    writeFileSync(join(home, "sessions", `${agent.pid}.json`), JSON.stringify({ pid: agent.pid, sessionId: "abc-123", status: "busy" }));
    // The goal record sits where the next read's look-back will cut into it, 20 bytes in,
    // before its "attachment" key: the cut line still holds the text grep looks for.
    const log = join(project, "abc-123.jsonl");
    const record = goal({ met: false, sentinel: true, condition: "Ship it" });
    const pad = n => `${JSON.stringify({ type: "user", text: "x".repeat(n - 25) })}\n`; // n + 1 bytes
    const first = turn("claude-opus-5-5", "xhigh", { model: "haiku", effort: "low", prompt: `${"long ".repeat(80)}prompt`, description: "Review the \"auth\" módule" });
    writeFileSync(log, `${first}\n${pad(9000 - first.length - 1)}${record}\n${pad(4096 + 20 - record.length - 2)}`);
    // One sub-agent still working, one that handed its report back.
    writeFileSync(join(subagents, "agent-a1.jsonl"), [prompt("Review the repo", "2026-11-13T11:14:14.969Z"), call("Read"), result("ok"), ""].join("\n"));
    writeFileSync(join(subagents, "agent-a1.meta.json"), JSON.stringify({ agentType: "general-high", description: "Review the repo", requestShape: "background" }));
    writeFileSync(join(subagents, "agent-a2.jsonl"), [prompt("Find it", "2026-11-13T11:00:00.000Z"), call("SubagentHandback"), result("{\"success\":true}"), ""].join("\n"));
    writeFileSync(join(subagents, "agent-a2.meta.json"), JSON.stringify({ agentType: "Explore", description: "Find it" }));
    // A report longer than the 64 KB read: its answer, which ends the turn, says it is done.
    const report = JSON.stringify({ type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_1", name: "SubagentHandback", input: { report: "y".repeat(70000) } }] } });
    writeFileSync(join(subagents, "agent-a3.jsonl"), [prompt("Write it up", "2026-11-13T11:01:00.000Z"), report, result("{\"success\":true}", { toolEndsTurn: true }), ""].join("\n"));
    // Stopped by the user.
    writeFileSync(join(subagents, "agent-a4.jsonl"), [prompt("Look around", "2026-11-13T11:02:00.000Z"), call("Read"), JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } }), ""].join("\n"));
    const env = { ...process.env, CLAUDE_CONFIG_DIR: home };
    const run = (read = new Map()) => parseProbe(execFileSync(shell, [...flags, "-c", PROBE, "sh", ...probeArgs([{ pid: agent.pid }], read)], { encoding: "utf8", env }), Date.now(), read);
    let probe;
    for (let i = 0; i < 40; i++) {
      probe = run();
      if (workOf([{ address: "t1", pid: agent.pid }], probe).get("t1")?.shells.length) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const work = workOf([{ address: "t1", pid: agent.pid }], probe).get("t1");
    assert.deepEqual(work.session, { status: "busy" });
    assert.deepEqual(work.shells.map(shell => shell.text), ["sleep 30"]);
    assert.deepEqual(work.goal, { condition: "Ship it", check: "" });
    // The session's own model and effort, not the ones a tool call asked for.
    assert.deepEqual([work.model, work.effort], ["claude-opus-5-5", "xhigh"]);
    // The context that turn was sent, what it was doing (its description, though it comes after
    // a long input), and the session's id.
    assert.deepEqual([work.context, work.activity, work.id], [3210, { tool: "Agent", detail: "Review the \"auth\" módule" }, "abc-123"]);
    assert.deepEqual(work.subagents, [{ id: "a1", type: "general-high", description: "Review the repo", background: true, started: Date.parse("2026-11-13T11:14:14.969Z") }]);
    // The same session open in a second process (resumed twice): read once, listed once.
    const child = [...probe.procs.values()].find(proc => proc.parent === String(agent.pid));
    writeFileSync(join(home, "sessions", `${child.pid}.json`), JSON.stringify({ pid: Number(child.pid), sessionId: "abc-123", status: "busy" }));
    const twice = execFileSync(shell, [...flags, "-c", PROBE, "sh", ...probeArgs([{ pid: agent.pid }])], { encoding: "utf8", env });
    assert.equal(twice.split("\n").filter(line => line.startsWith("Z abc-123 ")).length, 1);
    assert.equal(twice.split("\n").filter(line => line.startsWith("T abc-123 a1 ")).length, 1);
    rmSync(join(home, "sessions", `${child.pid}.json`));
    // Grown a little: the look-back starts inside the goal record. The cut line is skipped,
    // and the goal stays.
    appendFileSync(log, pad(200));
    assert.ok(probeArgs([], probe.read).includes(`abc-123=${probe.read.get("abc-123").bytes}@-work-app`));
    const grown = run(probe.read);
    assert.deepEqual(grown.goals.get("abc-123"), { condition: "Ship it", check: "" });
    // No new turn: the model stands. A turn after "/model" replaces it; one cut short doesn't.
    assert.deepEqual([grown.models.get("abc-123").model, grown.models.get("abc-123").effort, grown.models.get("abc-123").activity.tool], ["claude-opus-5-5", "xhigh", "Agent"]);
    appendFileSync(log, `${turn("claude-fable-5-2", "high")}\n${turn("claude-haiku-5-5", "low").slice(0, -30)}`);
    const switched = run(grown.read).models.get("abc-123");
    assert.deepEqual([switched.model, switched.effort, switched.context, switched.activity], ["claude-fable-5-2", "high", 3210, { tool: "Agent", detail: "" }]);
    appendFileSync(log, "\n");
    // "/goal clear" appends a met sentinel, found in the new bytes. The sub-agent finishes.
    appendFileSync(log, `${goal({ met: true, sentinel: true, condition: "Ship it" })}\n`);
    appendFileSync(join(subagents, "agent-a1.jsonl"), `${call("SubagentHandback")}\n`);
    const cleared = run(grown.read);
    assert.equal(cleared.goals.get("abc-123"), null);
    assert.ok(cleared.read.get("abc-123").bytes > grown.read.get("abc-123").bytes);
    assert.deepEqual(cleared.subagents.get("abc-123"), []);
    // Idle: sub-agents are not looked for at all.
    writeFileSync(join(home, "sessions", `${agent.pid}.json`), JSON.stringify({ pid: agent.pid, sessionId: "abc-123", status: "idle" }));
    assert.equal(run(cleared.read).subagents.size, 0);
  });
}

// A launcher (agp) gives each agent its own CLAUDE_CONFIG_DIR, which the probe doesn't have:
// its session file is found in any ~/.claude* folder, but not one an earlier process left
// under the same ID. A resumed session's file names its new ID, not the one it resumed.
test("the probe finds a session file in another config folder, not a stale one", { skip: !existsSync("/bin/sh") }, () => {
  const home = mkdtempSync(join(tmpdir(), "agent-sidebar-"));
  try {
    const conf = join(home, ".claude-acct");
    const subagents = join(conf, "projects", "-work-app", "new-456", "subagents");
    mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
    mkdirSync(join(conf, "sessions"), { recursive: true });
    mkdirSync(subagents, { recursive: true });
        // This test's process started moments ago, well within the five minutes allowed.
    const started = Date.now();
    writeFileSync(join(home, ".claude", "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "stale-1", startedAt: started - 86400000, status: "busy" }));
    writeFileSync(join(conf, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "new-456", startedAt: started, status: "busy" }));
    writeFileSync(join(conf, "projects", "-work-app", "new-456.jsonl"), "");
    writeFileSync(join(subagents, "agent-a1.jsonl"), [prompt("Review it", "2026-11-13T11:14:14.969Z"), call("Read"), ""].join("\n"));
    writeFileSync(join(subagents, "agent-a1.meta.json"), JSON.stringify({ agentType: "adv-article", description: "Adversarial review: article", requestShape: "background" }));
    const env = { ...process.env, HOME: home };
    delete env.CLAUDE_CONFIG_DIR;
    const probe = parseProbe(execFileSync("/bin/sh", ["-c", PROBE, "sh", ...probeArgs([{ pid: process.pid }])], { encoding: "utf8", env }));
    const work = workOf([{ address: "t1", pid: process.pid }], probe).get("t1");
    assert.equal(work.id, "new-456");
    assert.deepEqual(work.subagents.map(sub => sub.description), ["Adversarial review: article"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// What a transcript gains while it is read is left for the next look, never skipped. A
// stand-in tail appends to the transcript just before it runs.
test("a transcript that grows while it is read loses no goal record", { skip: !existsSync("/bin/sh") }, t => {
  const home = mkdtempSync(join(tmpdir(), "agent-sidebar-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = join(home, "projects", "-work-app");
  mkdirSync(project, { recursive: true });
  mkdirSync(join(home, "sessions"));
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "abc-123", status: "idle" }));
  const log = join(project, "abc-123.jsonl");
  writeFileSync(log, "");
  const tail = join(home, "bin", "tail");
  writeFileSync(tail, `#!/bin/sh\n[ -f "${home}/grow" ] && cat "${home}/grow" >> "${log}"\nexec ${execFileSync("/bin/sh", ["-c", "command -v tail"], { encoding: "utf8" }).trim()} "$@"\n`);
  chmodSync(tail, 0o755);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: home, PATH: `${join(home, "bin")}:${process.env.PATH}` };
  const run = read => parseProbe(execFileSync("/bin/sh", ["-c", PROBE, "sh", ...probeArgs([{ pid: process.pid }], read)], { encoding: "utf8", env }), Date.now(), read);
  // Empty at the first look; then a goal as its very first line, read from the start.
  let probe = run(new Map());
  assert.equal(probe.read.get("abc-123").bytes, 0);
  appendFileSync(log, `${goal({ met: false, condition: "Ship it", reason: "Not yet" })}\n`);
  probe = run(probe.read);
  assert.deepEqual(probe.goals.get("abc-123"), { condition: "Ship it", check: "Not yet" });
  // "/goal clear", then 10 KB more arrives between the size check and the read.
  appendFileSync(log, `${goal({ met: true, sentinel: true, condition: "Ship it" })}\n${JSON.stringify({ type: "user", text: "x".repeat(8000) })}\n`);
  writeFileSync(join(home, "grow"), `${JSON.stringify({ type: "user", text: "z".repeat(10000) })}\n`);
  probe = run(probe.read);
  assert.equal(probe.goals.get("abc-123"), null);
  rmSync(join(home, "grow"));
  assert.equal(run(probe.read).goals.get("abc-123"), null);
});

test("what the probe read of a session's last turn is kept until a newer turn is read", () => {
  const first = parseProbe("Z s1 500\nZ s2 900\nE s1 claude-opus-5-5 xhigh\nE s2 claude-sonnet-4-5[1m] -\nE s3 rm$(x) high\n");
  const said = (probe, id) => { const m = probe.models.get(id); return [m.model, m.effort, m.context, m.activity]; };
  assert.deepEqual(said(first, "s1"), ["claude-opus-5-5", "xhigh", null, null]);
  assert.deepEqual(said(first, "s2"), ["claude-sonnet-4-5[1m]", null, null, null]);
  assert.equal(first.models.has("s3"), false);
  const second = parseProbe(`Z s1 500\nZ s2 950\nE s2 claude-fable-5-2 high 159000\nX s2 "type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"npm test","description":"Run the tests"}\n`, Date.now(), first.read);
  assert.deepEqual(said(second, "s1"), ["claude-opus-5-5", "xhigh", null, null]);
  assert.deepEqual(said(second, "s2"), ["claude-fable-5-2", "high", 159000, { tool: "Bash", detail: "Run the tests" }]);
  // Unchanged, all of it stands; a later turn with no tool call is doing nothing we can name.
  assert.deepEqual(said(parseProbe("Z s1 500\nZ s2 950\n", Date.now(), second.read), "s2"), said(second, "s2"));
  assert.equal(parseProbe("Z s2 990\nE s2 claude-fable-5-2 high 160000\nX s2 -\n", Date.now(), second.read).models.get("s2").activity, null);
  // A change of model or effort is news: the sidebar redraws.
  const work = probe => new Map([["t1", { at: 1, session: null, goal: null, shells: [], subagents: [], ...probe.models.get("s2") }]]);
  assert.notEqual(signature(work(first)), signature(work(second)));
});

test("a machine says what kind it is and what it runs; anything else is no answer", { skip: !existsSync("/bin/sh") }, () => {
  assert.deepEqual(["laptop\n", " desktop ", "server", "toaster", "", undefined].map(machineKind), ["laptop", "desktop", "server", null, null, null]);
  assert.deepEqual(["laptop macos\n", "server ubuntu", "desktop arch ", "server linux", "server beos", "laptop", undefined].map(machineOs), ["macos", "ubuntu", "arch", "linux", null, null, null]);
  assert.equal(machineKind("server debian"), "server");
  assert.equal(machineOs("desktop omarchy"), "omarchy");
  const here = execFileSync("/bin/sh", ["-c", KIND], { encoding: "utf8" });
  assert.ok(machineKind(here));
  assert.ok(machineOs(here));
});

test("a session with no transcript to read takes its model from its command line", () => {
  assert.deepEqual(flagsOf("claude --model claude-opus-5-5"), { model: "claude-opus-5-5", effort: null });
  assert.deepEqual(flagsOf("/Users/me/.local/bin/claude --effort XHIGH --model=opus[1m] --resume abc"), { model: "opus[1m]", effort: "xhigh" });
  for (const args of ["claude", "claude --resume abc", "node server.js --model claude-opus-5-5", "claude --model $(rm)", "", undefined]) assert.equal(flagsOf(args), null);
  // No session file and no id on the command line (as on some machines): the flag is all there is.
  const bare = parseProbe("P 10 1 05:00 claude --model claude-opus-5-5\nP 20 1 05:00 /bin/zsh\nP 21 20 04:00 claude --model claude-haiku-5-5\n", 1000000);
  const work = workOf([{ address: "t1", pid: 10 }, { address: "t2", pid: 20 }], bare);
  assert.deepEqual([work.get("t1").model, work.get("t1").effort, work.get("t2").model], ["claude-opus-5-5", null, "claude-haiku-5-5"]);
  // A transcript that was read wins: "/model" changes it, not the command line.
  const read = parseProbe("P 10 1 05:00 claude --model claude-opus-5-5\nL 10 s1\nZ s1 500\nE s1 claude-fable-5-2 high\n", 1000000);
  assert.deepEqual([workOf([{ address: "t1", pid: 10 }], read).get("t1").model, workOf([{ address: "t1", pid: 10 }], read).get("t1").effort], ["claude-fable-5-2", "high"]);
});

test("what a tool call is about is read from its start, however it was cut", () => {
  const call = (name, input) => `"type":"tool_use","id":"toolu_1","name":"${name}","input":${JSON.stringify(input)}`;
  assert.deepEqual(activityOf(call("Bash", { command: "npm test", description: "Run the tests" })), { tool: "Bash", detail: "Run the tests" });
  assert.deepEqual(activityOf(call("Edit", { file_path: "/Users/me/app/src/main.js", old_string: "a" })), { tool: "Edit", detail: "main.js" });
  assert.deepEqual(activityOf(call("AskUserQuestion", { questions: [{ question: "Which \"database\"?", header: "DB" }] })), { tool: "AskUserQuestion", detail: "Which \"database\"?" });
  assert.deepEqual(activityOf(call("mcp__github__create_issue", { title: "x" })), { tool: "create_issue", detail: "" });
  // Cut inside a string, an escape or a character: what is whole is kept.
  assert.deepEqual(activityOf(call("Bash", { command: "echo one two three" }).slice(0, -12)), { tool: "Bash", detail: "echo one" });
  assert.deepEqual(activityOf(`"type":"tool_use","name":"Bash","input":{"command":"say \\u00`), { tool: "Bash", detail: "say" });
  assert.deepEqual(activityOf(`"type":"tool_use","name":"Bash","input":{"command":"caf\uFFFD`), { tool: "Bash", detail: "caf" });
  assert.equal(activityOf("-"), null);
  assert.equal(activityOf(`"type":"tool_use","id":"toolu_1","na`), null);
});

test("how busy a machine is reads from one line; anything else is no answer", () => {
  assert.deepEqual(parseStats("U 23 55902535680 68719476736 33 939732115456 1995165736960\n", 5),
    { cpu: 0.23, used: 55902535680, total: 68719476736, pressure: 0.33, disk: { used: 939732115456, total: 1995165736960 }, at: 5 });
  // Linux has no pressure; a machine with no memory or disk figure still has the others.
  assert.deepEqual(parseStats("U 7 3000 8000 - 0 0", 5), { cpu: 0.07, used: 3000, total: 8000, pressure: null, disk: null, at: 5 });
  assert.deepEqual(parseStats("U 40 0 0 - 10 20", 5), { cpu: 0.4, used: null, total: null, pressure: null, disk: { used: 10, total: 20 }, at: 5 });
  assert.deepEqual(parseStats("noise\nU - 9000 8000 -\n", 5), { cpu: null, used: 8000, total: 8000, pressure: null, disk: null, at: 5 });
  assert.deepEqual(parseStats("U - 0 0 - 5 4", 5).disk, { used: 4, total: 4 });
  for (const junk of ["U - 0 0 -", "U - 0 0 - 0 0", "U 23 1 2", "U 23 1 2 3 4", "U x 1 2 3", "U 2345 1 2 3", "", undefined]) assert.equal(parseStats(junk), null, junk);
});

test("this computer's figures come from herdr-stats' snapshot while it is fresh", () => {
  const snap = (extra = {}) => JSON.stringify({ v: 1, t: 1000, cpu: { total: 0.403 }, mem: { used: 55300292608, total: 68719476736, pressure: 0.32 },
    disk: { available: 1055434911744, total: 1995165736960, used: 13759616000 }, ...extra });
  // Its disk is full by whatever isn't available, not by what its own volume uses.
  assert.deepEqual(snapshotStats(snap(), 3000), { cpu: 0.403, used: 55300292608, total: 68719476736, pressure: 0.32, disk: { used: 1995165736960 - 1055434911744, total: 1995165736960 }, at: 1000 });
  assert.equal(snapshotStats(snap(), 7000), null); // its sampler stopped
  assert.equal(snapshotStats(snap({ v: 2 }), 3000), null);
  assert.deepEqual(snapshotStats(snap({ mem: null, disk: null }), 3000), { cpu: 0.403, used: null, total: null, pressure: null, disk: null, at: 1000 });
  for (const junk of [null, "", "{", "[]", snap({ t: "now" }), snap({ cpu: null, mem: null, disk: null })]) assert.equal(snapshotStats(junk, 3000), null, junk);
});

// Stand-ins for the commands STATS runs, as a Mac and a Linux machine print them.
// df's sizes are in KB; used is everything not available.
const DF = "printf 'Filesystem     1024-blocks      Used  Available Capacity  Mounted on\\n/dev/disk3s1s1  1948404040  13759616 1030697716     2%%    /\\n'";
const DISK = `${(1948404040 - 1030697716) * 1024} ${1948404040 * 1024}`;
function standIns(t, system, commands) {
  const bin = mkdtempSync(join(tmpdir(), "agent-sidebar-stats-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  for (const [name, body] of Object.entries({ uname: `echo ${system}`, df: DF, ...commands })) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return execFileSync("/bin/sh", ["-c", STATS], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
}

test("a Mac is measured as herdr-stats measures it", { skip: !existsSync("/bin/sh") }, t => {
  const out = standIns(t, "Darwin", {
    iostat: "printf '            cpu    load average\\n    us sy id   1m   5m   15m\\n     7  5 88  3.85 4.91 4.46\\n    16  5 79  3.94 4.91 4.46\\n'",
    sysctl: "printf '68719476736\\n72\\n'",
    vm_stat: `cat <<'EOF'
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    29689.
Pages wired down:                             489356.
Pages purgeable:                               54720.
Anonymous pages:                             2266227.
Pages occupied by compressor:                 629724.
EOF`,
  });
  // CPU from the second report; memory is app (anonymous less purgeable), wired and compressed.
  assert.equal(out, `U 21 ${(2266227 - 54720 + 489356 + 629724) * 16384} 68719476736 28 ${DISK}\n`);
});

test("a Linux machine is measured from /proc, a second apart", { skip: !existsSync("/bin/sh") }, t => {
  const out = standIns(t, "Linux", {
    // The first read, then the second: 100 more busy jiffies and 300 more idle or waiting.
    head: `if [ -f "$0.again" ]; then echo 'cpu  1060 10 240 9250 50 0 0 0 0 0'; else : > "$0.again"; echo 'cpu  1000 10 200 9000 0 0 0 0 0 0'; fi`,
    sleep: ":",
    cat: "printf 'MemTotal:       16000000 kB\\nMemFree:         2000000 kB\\nMemAvailable:    6000000 kB\\n'",
  });
  assert.equal(out, `U 25 ${10000000 * 1024} ${16000000 * 1024} - ${DISK}\n`);
  // No df: no disk, and the rest as before.
  assert.equal(standIns(t, "Darwin", { df: "exit 1", iostat: "echo '16 5 79'", sysctl: "printf '100\\n50\\n'", vm_stat: "echo" }), "U 21 0 100 50 0 0\n");
});

test("this machine says how busy it is", { skip: !["darwin", "linux"].includes(process.platform) }, () => {
  const reading = parseStats(execFileSync("/bin/sh", ["-c", STATS], { encoding: "utf8" }));
  assert.ok(reading && reading.cpu !== null && reading.total > 0 && reading.used > 0 && reading.disk?.total > 0, JSON.stringify(reading));
});

test("a Codex run an agent started through a shell is found, with its model, effort and answer file", () => {
  assert.equal(codexRun("codex --version"), null);
  assert.equal(codexRun("node codex-mcp.js"), null);
  assert.deepEqual(codexRun("/Users/me/.local/bin/codex exec -m gpt-6.2-astra -c model_reasoning_effort=high -s read-only -C /tmp/a -o /tmp/a/out/r2-write-side.md -"),
    { title: "Codex run: r2 write side", model: "gpt-6.2-astra", effort: "high" });
  assert.deepEqual(codexRun("codex review --base main"), { title: "Codex review", model: null, effort: null });
  assert.deepEqual(codexRun("codex -m gpt-6.2-astra exec --output-last-message=/tmp/final.md -"), { title: "Codex run: final", model: "gpt-6.2-astra", effort: null });
  assert.equal(codexRun("codex -m exec resume"), null); // "exec" is the model there
  const now = Date.UTC(2026, 10, 21, 12);
  const snapshot = cmd => `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval '${cmd}' < /dev/null`;
  const probe = parseProbe([
    "P 900 1 10:00 claude",
    `P 902 900 03:00 ${snapshot("codex exec -m gpt-6.2-astra - < brief.md")}`,
    "P 903 902 03:00 codex exec -m gpt-6.2-astra -",
    "P 904 903 00:10 codex exec --help",              // something Codex ran itself
    `P 910 900 01:00 ${snapshot("sh review.sh")}`,
    "P 911 910 01:00 sh review.sh",
    "P 912 911 01:00 /bin/sh -c x",
    "P 913 912 00:59 codex review",                   // four levels down, through a script
    "P 920 1 10:00 run-review",                       // a wrapper running Codex is no session's sub-agent
    "P 921 920 05:00 codex exec -",
    `P 914 913 00:30 ${snapshot("codex exec -")}`,  // a Codex run's own shell starting another
    "P 915 914 00:30 codex exec -",
    "",
  ].join("\n"), now);
  assert.deepEqual(workOf([{ address: "t2", pid: "920" }], probe).get("t2").codex, []);
  const work = workOf([{ address: "t1", pid: "900" }], probe).get("t1");
  assert.deepEqual(work.codex.map(run => [run.id, run.title, run.model, run.started]),
    [["codex-903", "Codex run", "gpt-6.2-astra", now - 180000], ["codex-913", "Codex review", null, now - 59000]]);
});
