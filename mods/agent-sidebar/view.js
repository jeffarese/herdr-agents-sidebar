// A Claude Code sub-agent, shown as it works: a click on its row opens a terminal (on the
// sub-agent's own machine, through hc) that follows its transcript and prints it readably. The
// terminal carries herdr.hidden, so it is never listed as a session of its own, and
// agent-sidebar.view, so a second click shows the same one again. Pure, so it can be tested.

export const VIEW_LABEL = "agent-sidebar.view";
// It closes itself once the transcript has been quiet this long, as the probe stops listing it.
const QUIET_MINUTES = 15;

const ID = /^[0-9A-Za-z][0-9A-Za-z_-]{0,127}$/;

// POSIX sh. Arguments: the session's id, the sub-agent's id, then "once" to print what there is
// and stop (for tests). Finds the transcript in any Claude Code config folder.
export const VIEW = String.raw`session=$1 agent=$2 mode=$3
f=
for dir in "$CLAUDE_CONFIG_DIR" "$HOME"/.claude "$HOME"/.claude-*; do
  [ -n "$dir" ] || continue
  for found in "$dir"/projects/*/"$session"/subagents/agent-"$agent".jsonl; do
    [ -f "$found" ] && { f=$found; break 2; }
  done
done
if [ -z "$f" ]; then
  echo "This sub-agent's transcript isn't on this machine."
  [ "$mode" = once ] || sleep 30
  exit 1
fi
meta=$(cat "$(dirname "$f")/agent-$agent.meta.json" 2>/dev/null)
fmt='
function dec(s, max,   out, c, e) {
  s = substr(s, 1, max * 2 + 32); out = ""
  while (s != "") {
    if (match(s, /^[^"\\]+/)) { out = out substr(s, 1, RLENGTH); s = substr(s, RLENGTH + 1) }
    c = substr(s, 1, 1)
    if (c != "\\") break
    e = substr(s, 2, 1); s = substr(s, 3)
    if (e == "n") out = out "\n"
    else if (e == "t") out = out "  "
    else if (e == "u") { if (substr(s, 1, 2) != "00") out = out "?"; s = substr(s, 5) }
    else if (e != "r") out = out e
    if (length(out) > max) break
  }
  return out
}
function after(s, key, max,   i) { i = index(s, "\"" key "\":\""); return i ? dec(substr(s, i + length(key) + 4), max) : "" }
# The first line that says something, without markup tags (a tool result often opens with them).
function first(s,   n, part, i) { n = split(s, part, "\n"); for (i = 1; i <= n; i++) { gsub(/<[^>]*>/, "", part[i]); if (part[i] ~ /[^ {}\[\]]/) return part[i] } return "" }
function cut(s, n) { gsub(/\t/, "  ", s); return length(s) > n ? substr(s, 1, n - 1) "…" : s }
function block(s, lines, pre,   n, part, i) {
  sub(/^\n+/, "", s); sub(/\n+$/, "", s)
  n = split(s, part, "\n")
  for (i = 1; i <= n && i <= lines; i++) print pre part[i]
  if (n > lines) print pre dim "… " (n - lines) " more lines" off
}
function said(s, head) {
  if (s ~ /^<system-reminder>/ || s == "") return
  sub(/^<teammate-message[^>]*>\n?/, "", s); sub(/<\/teammate-message>[ \n]*$/, "", s)
  print ""; print bold head off; block(s, head == "Task" ? 40 : 20, "  ")
}
function tool(item,   name, detail, keys, n, i) {
  name = after(item, "name", 80)
  if (name == "SubagentHandback") { print ""; print green bold "Report" off; block(after(item, "report", 40000), 400, "  "); return }
  n = split("description command file_path pattern url query prompt skill subject code", keys, " ")
  item = substr(item, 1, 8000)
  for (i = 1; i <= n; i++) if ((detail = first(after(item, keys[i], 400))) != "") break
  print cyan "● " name off "  " cut(detail, 150)
}
function assistant(body,   t, u, at) {
  while (1) {
    t = index(body, "{\"type\":\"text\",\"text\":\""); u = index(body, "{\"type\":\"tool_use\",")
    if (!t && !u) break
    if (t && (!u || t < u)) { said(dec(substr(body, t + 23), 20000), "Says"); at = t + 23 }
    else { tool(substr(body, u)); at = u + 20 }
    body = substr(body, at)
  }
}
function results(body,   r, c, s, text) {
  if (!index(body, "\"type\":\"tool_result\"")) {
    while ((r = index(body, "{\"type\":\"text\",\"text\":\""))) { said(dec(substr(body, r + 23), 20000), "Message"); body = substr(body, r + 23) }
    return
  }
  while ((r = index(body, "\"type\":\"tool_result\""))) {
    s = substr(body, r)
    c = index(s, "\"content\":")
    text = ""
    if (c) {
      s = substr(s, c + 10)
      if (substr(s, 1, 1) == "\"") text = dec(substr(s, 2), 2000)
      else text = after(substr(s, 1, 4000), "text", 2000)
    }
    text = first(text)
    if (index(body, "\"is_error\":true")) print red "  ⎿ " cut(text, 150) off
    else if (text != "") print dim "  ⎿ " cut(text, 150) off
    body = substr(body, r + 20)
  }
}
BEGIN { dim = "\033[2m"; bold = "\033[1m"; cyan = "\033[36m"; green = "\033[32m"; red = "\033[31m"; off = "\033[0m" }
substr($0, 1, 30) ~ /^[{]"type":"api-request/ || index($0, "\"isVirtual\":true") { next }
{
  r = index($0, "\"role\":\""); if (!r) next
  role = substr($0, r + 8, 4)
  rest = substr($0, r)
  if (role == "assi" && index(substr($0, 1, r), "\"model\":\"<synthetic>\"")) next
  c = index(rest, "\"content\":"); if (!c) next
  body = substr(rest, c + 10)
  if (role == "user") {
    if (substr(body, 1, 1) == "\"") said(dec(substr(body, 2), 20000), seen++ ? "Message" : "Task")
    else results(body)
  } else if (role == "assi") {
    assistant(body)
    # A turn arrives in pieces (its thinking, then its text) that each say how it stopped.
    if (index($0, "\"stop_reason\":\"end_turn\"") && index(body, "{\"type\":\"text\",")) print dim "— turn ended —" off
  }
  fflush()
}'
title=$(printf '%s' "$meta" | sed -n 's/.*"description":"\([^"]*\)".*/\1/p')
type=$(printf '%s' "$meta" | sed -n 's/.*"agentType":"\([^"]*\)".*/\1/p')
[ -n "$title" ] || title=Sub-agent
[ -n "$type" ] || type=sub-agent
printf '\033]0;%s\007' "$title"
printf '\033[1m%s\033[0m  \033[2m%s · read-only\033[0m\n' "$title" "$type"
if [ "$mode" = once ]; then
  awk "$fmt" "$f"
  exit 0
fi
# Quiet for QUIET minutes: it is done, and so is this view.
( while sleep 30; do
    [ -n "$(find "$f" -mmin -QUIET 2>/dev/null)" ] || { printf '\n\033[2mQuiet for QUIET minutes: closing.\033[0m\n'; sleep 5; kill 0; }
  done ) &
tail -n +1 -f "$f" | awk "$fmt"
`.replaceAll("QUIET", String(QUIET_MINUTES));

// The hc arguments that start the view for a sub-agent row, or null when it isn't one.
export function viewArgs(row) {
  const sub = row?.subagent;
  if (!sub || !ID.test(sub.session ?? "") || !ID.test(sub.agent ?? "")) return null;
  // Its name is what the peek's header shows (unique among live terminals: one view each).
  const name = `view-${sub.agent.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}`.slice(0, 32);
  return ["run", "--bg", "--json", "--no-parent", "--no-notify", "--rm", "--name", name,
    "--label", "herdr.hidden=1", "--label", `${VIEW_LABEL}=${sub.agent}`,
    ...(row.machine ? ["--on", row.machine] : []),
    "--", "sh", "-c", VIEW, "sh", sub.session, sub.agent];
}

// The view already open for a sub-agent row, if any: its terminal's address.
export function openView(row, terminals) {
  const agent = row?.subagent?.agent;
  if (!agent) return null;
  const here = address => row.machine ? String(address ?? "").startsWith(`${row.machine}/`) : !String(address ?? "").includes("/");
  return (terminals ?? []).find(t => t?.labels?.[VIEW_LABEL] === agent && here(t.address))?.address ?? null;
}
