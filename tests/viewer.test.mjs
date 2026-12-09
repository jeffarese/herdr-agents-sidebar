// The script that shows a sub-agent's transcript (view.js), run once over a made-up one.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VIEW, viewArgs, openView } from "../mods/agent-sidebar/view.js";

const line = record => JSON.stringify({ isSidechain: true, agentId: "a1", ...record });
const user = content => line({ type: "user", message: { role: "user", content } });
const said = (content, extra = {}) => line({ message: { model: "claude-opus-5-5", type: "message", role: "assistant", content, ...extra }, type: "assistant" });

test("the viewer prints the task, tool calls, results and the report, finding the transcript in any config folder", { skip: !existsSync("/bin/sh") }, () => {
  const home = mkdtempSync(join(tmpdir(), "agent-sidebar-view-"));
  try {
    const dir = join(home, ".claude-acct", "projects", "-work-app", "sess-1", "subagents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "agent-a1.meta.json"), JSON.stringify({ agentType: "Explore", description: "Find the callers" }));
    writeFileSync(join(dir, "agent-a1.jsonl"), [
      user('<teammate-message teammate_id="lead">\nFind every caller of "useCart".\n</teammate-message>'),
      user("<system-reminder>\nnot shown\n</system-reminder>"),
      JSON.stringify({ type: "api-request-blob", message: { role: "user", content: "not shown either" } }),
      said([{ type: "thinking", thinking: "", signature: "x" }]),
      said([{ type: "tool_use", id: "t1", name: "Grep", input: { pattern: "useCart\\(", path: "src" } }]),
      user([{ tool_use_id: "t1", type: "tool_result", content: "<result>\nsrc/a.ts:3\nsrc/b.ts:9\n</result>" }]),
      said([{ type: "tool_use", id: "t2", name: "Bash", input: { command: "false", description: "Fail on purpose" } }]),
      user([{ tool_use_id: "t2", type: "tool_result", content: "exit 1", is_error: true }]),
      said([{ type: "text", text: "Two callers: a.ts and b.ts." }], { stop_reason: "end_turn" }),
      "",
    ].join("\n"));
    const env = { ...process.env, HOME: home };
    delete env.CLAUDE_CONFIG_DIR;
    const out = execFileSync("/bin/sh", ["-c", VIEW, "sh", "sess-1", "a1", "once"], { encoding: "utf8", env }).replace(/\x1b\[[0-9;]*m|\x1b\][^\x07]*\x07/g, "");
    assert.equal(out, [
      "Find the callers  Explore · read-only", "", "Task", '  Find every caller of "useCart".',
      "● Grep  useCart\\(", "  ⎿ src/a.ts:3", "● Bash  Fail on purpose", "  ⎿ exit 1",
      "", "Says", "  Two callers: a.ts and b.ts.", "— turn ended —", "",
    ].join("\n"));
    // Not on this machine: it says so.
    const none = spawnSync("/bin/sh", ["-c", VIEW, "sh", "sess-9", "a1", "once"], { encoding: "utf8", env });
    assert.deepEqual([none.status, none.stdout.trim()], [1, "This sub-agent's transcript isn't on this machine."]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("only a sub-agent row with plain ids gets a view, and an open one is found on its own machine", () => {
  assert.equal(viewArgs({ subagent: { session: "s1; rm -rf /", agent: "a1" } }), null);
  assert.equal(viewArgs({ subagent: { session: null, agent: "a1" } }), null);
  assert.equal(viewArgs({ address: "t1" }), null);
  const terminals = [{ address: "work/t4", labels: { "agent-sidebar.view": "a1" } }, { address: "t5", labels: { "agent-sidebar.view": "a1" } }];
  assert.equal(openView({ machine: null, subagent: { agent: "a1" } }, terminals), "t5");
  assert.equal(openView({ machine: "work", subagent: { agent: "a1" } }, terminals), "work/t4");
  assert.equal(openView({ machine: "other", subagent: { agent: "a1" } }, terminals), null);
});
