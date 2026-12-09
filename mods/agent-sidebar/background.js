// Work Herdr's status cannot see: what an agent left running after its turn ended, and the
// sub-agents running inside it. Read on the agent's own machine from its process tree and
// from Claude Code's files: the session file (~/.claude/sessions/<pid>.json), the last goal
// record in the session's transcript, and the transcripts of its sub-agents. The transcript
// also says which model and effort the session's last turn ran with. Pure, so the sidebar can
// test it; main.js runs PROBE through Herdr's exec.

// How often to look while nothing changes. A machine is also looked at within a second of
// one of its agents changing status, which is when background work starts or ends, except
// "/goal clear", which this interval catches.
export const PROBE_MS = 10000;
// Older readings are ignored, so a machine that stops answering cannot pin rows in Working.
export const STALE_MS = 45000;
// A sub-agent whose transcript has been quiet this long is taken as stopped.
const QUIET_MINUTES = 15;
// Transcripts read in full in one look, at most (always at least one): the rest wait for the
// next look, so a first look over very long sessions can't run into exec's time limit.
const FULL_READ_BYTES = 256 * 1024 * 1024;
// Bytes read again before the last read's end: a goal record (a few KB) still being written.
const SLACK = 4096;
// On a first look, the model and effort come from this much of the transcript's end.
const TURN_TAIL_BYTES = 1024 * 1024;

// POSIX sh. Arguments: the agent terminals' foreground process IDs, then what was read
// before: <session>=<bytes>@<folder> for a session's transcript (<folder>: its project
// folder), <agent>=<bytes> for a sub-agent's. Prints, one record a line:
//   P <pid> <ppid> <elapsed> <args>   every process up to three levels under an argument
//   S <pid> <json>                    Claude Code's session file for that process
//   L <pid> <session> <folder>        the session whose transcript was found for it
//   Z <session> <bytes>               that transcript's size
//   G <session> * [<json>]            read in full: its last goal record, if any
//   G <session> + <json>              the last goal record among bytes added since the last read
//                                     (no Z line: too much to read in full this time)
//   E <session> <model> <effort|-> <tokens|->   its last turn, when one was read: the model and
//                                     effort it ran with and the context it was sent
//   X <session> <text|->              the start of that turn's last tool call, if it made one
//                                     (at most 480 bytes: its name, the first of its input and
//                                     its description)
//   T <session> <agent> <bytes>       a sub-agent transcript written in the last few minutes
//   M <agent> <json>                  a new sub-agent's description (its .meta.json)
//   A <agent> run|done                a changed sub-agent: still going, or handed back
//   B <agent> <timestamp>             when a new sub-agent started
// Only what changed since the last read is read, so a look usually costs a ps, an awk, a wc
// and a tail for each transcript that grew: transcripts run to hundreds of MB, and starting a
// program is slow on some Macs. Lookups happen in awk, which stays fast with many agents. A
// transcript that grew is read from where the last read ended, so whatever it gains while
// it is read is left for the next look, never skipped.
// A plain template: \${ is the shell's own expansion and \\n stays \n for printf.
export const PROBE = `PROBE_DIR=\${CLAUDE_CONFIG_DIR:-$HOME/.claude}
mark='"attachment":{"type":"goal_status"'
nl='
'
# Every Claude Code config folder a session file may be in, this one first: a launcher (agp,
# say) runs each agent with its own CLAUDE_CONFIG_DIR, which this probe's environment lacks.
PROBE_DIRS=$PROBE_DIR
for dir in "$HOME"/.claude "$HOME"/.claude-*; do
  [ "$dir" != "$PROBE_DIR" ] && [ -d "$dir/sessions" ] && PROBE_DIRS="$PROBE_DIRS$nl$dir"
done
export PROBE_DIR PROBE_DIRS
roots= known=
for arg; do
  case $arg in *=*) known="$known $arg" ;; *) roots="$roots $arg" ;; esac
done
# For awk: the id in a path (.../<id>.jsonl or .../agent-<id>.jsonl), and what was read before.
lib='function name(f,  n, part) { n = split(f, part, "/"); f = part[n]; sub(/^agent-/, "", f); sub(/[.]jsonl$/, "", f); return f }
function remember(  n, list, i, j, k, id) {
  n = split(known, list, " ")
  for (i = 1; i <= n; i++) {
    j = index(list[i], "="); k = index(list[i], "@"); id = substr(list[i], 1, j - 1)
    bytes[id] = (k ? substr(list[i], j + 1, k - j - 1) : substr(list[i], j + 1)) + 0
    if (k) folder[id] = substr(list[i], k + 1)
  }
}
function size_and_path() { size = $1 + 0; path = $0; sub(/^ *[0-9]+ /, "", path) }
# Seconds in an elapsed time as ps prints it, [[dd-]hh:]mm:ss.
function seconds(t,  d, i, n, part, s) {
  d = 0; if ((i = index(t, "-"))) { d = substr(t, 1, i - 1) + 0; t = substr(t, i + 1) }
  n = split(t, part, ":"); s = 0
  for (i = 1; i <= n; i++) s = s * 60 + part[i]
  return d * 86400 + s
}
# "<model> <effort|-> <tokens|->" from a finished assistant record of the session itself, else
# "": the model and effort it ran with, and how much context it was sent. The record itself
# never leaves the machine.
function count(s, key) { return match(s, "\\"" key "\\":[0-9]+") ? substr(s, RSTART + length(key) + 3, RLENGTH - length(key) - 3) + 0 : 0 }
# The start of that record: its last tool call (its name and the first of its input), or "-".
function doing(s,  at, i) {
  at = 0
  while ((i = index(substr(s, at + 1), "\\"type\\":\\"tool_use\\"")) > 0) at += i
  if (!at) return "-"
  s = substr(s, at)
  i = index(s, "\\"description\\":\\"")
  return substr(s, 1, 300) (i > 300 ? " " substr(s, i, 180) : "")
}
function turn(s,  m, e, u) {
  if (substr(s, length(s)) != "}" || index(s, "\\"isSidechain\\":true")) return ""
  if (match(s, /"requestedModel":"[^" ]+"/)) m = substr(s, RSTART + 18, RLENGTH - 19)
  else if (match(s, /"message":[{]"model":"[^" ]+"/)) m = substr(s, RSTART + 20, RLENGTH - 21)
  else return ""
  e = "-"
  if (match(s, /"perTurnEffort":"[A-Za-z]+"/)) e = substr(s, RSTART + 17, RLENGTH - 18)
  u = "-"
  if (match(s, /"usage":[{]/)) { u = substr(s, RSTART, 400); u = count(u, "input_tokens") + count(u, "cache_creation_input_tokens") + count(u, "cache_read_input_tokens") }
  return m " " e " " u
}'
# Before each file read from a byte offset: "==> <offset> <file> <==". Its first line is cut
# short, unless the read starts at the beginning. One field a line: lines run to MBs.
skip='BEGIN { FS = "\\n" }
/^==> [0-9]+ .* <==$/ { file = substr($0, 5, length($0) - 8); i = index(file, " "); cut = substr(file, 1, i - 1) + 0 > 1; file = substr(file, i + 1); next }
cut { cut = 0; next }'

# The processes under each agent, its Claude Code session file, and the session's id.
procs=$(ps -A -ww -o pid= -o ppid= -o etime= -o args= 2>/dev/null | awk -v roots="$roots" -v known="$known" "$lib"'
  BEGIN { remember(); n = split(roots, list, " "); for (i = 1; i <= n; i++) depth[list[i]] = 0 }
  { pid[NR] = $1; up[NR] = $2; age[NR] = seconds($3); line[NR] = $0 }
  END {
    if (!NR) exit 1
    srand(); now = srand()
    ndirs = split(ENVIRON["PROBE_DIRS"], dirs, "\\n")
    for (round = 0; round < 4; round++)
      for (i = 1; i <= NR; i++)
        if (!(pid[i] in depth) && (up[i] in depth) && depth[up[i]] < 4) depth[pid[i]] = depth[up[i]] + 1
    for (i = 1; i <= NR; i++) {
      if (!(pid[i] in depth)) continue
      print "P " line[i]
      # Its session file, in whichever config folder holds one that started when it did (a
      # file left by an earlier process with the same ID did not): the closest, within 5 min.
      session = ""; conf = ENVIRON["PROBE_DIR"]; best = -1
      for (d = 1; d <= ndirs; d++) {
        file = dirs[d] "/sessions/" pid[i] ".json"
        found = ""
        if ((getline found < file) > 0) {
          off = 0
          if (match(found, /"startedAt":[0-9]+/)) { off = substr(found, RSTART + 12, RLENGTH - 12) / 1000 - (now - age[i]); if (off < 0) off = -off }
          if (off < 300 && (best < 0 || off < best)) { best = off; session = found; conf = dirs[d] }
        }
        close(file)
      }
      if (session != "") print "S " pid[i] " " session
      id = ""
      if (match(session, /"sessionId":"[0-9A-Za-z][0-9A-Za-z-]*"/)) id = substr(session, RSTART + 13, RLENGTH - 14)
      else if (session == "") {
        # No session file (some machines write none): a claude command line may name it.
        n = split(line[i], word, " "); cmd = word[4]; sub(/.*\\//, "", cmd)
        if (cmd == "claude") for (j = 5; j < n; j++) if (word[j] == "--session-id" || word[j] == "--resume" || word[j] == "-r") { id = word[j + 1]; break }
        if (id !~ /^[0-9A-Za-z][0-9A-Za-z-]*$/) id = ""
      }
      # Sub-agents run only while Claude Code is busy or asking, which its session file says.
      if (id != "") print "I " pid[i] " " id " " (session == "" || session ~ /"status":"(busy|waiting)"/) " " (id in folder ? folder[id] : "-") " " conf
    }
  }') || exit 1 # no process list: say so, rather than "nothing running"
[ -n "$procs" ] || exit 0
printf '%s\\n' "$procs"

# Each session's transcript: in the folder it was in last time, or found again (the newest,
# if a resumed session left one in two folders). A session open twice is read once.
set --
subs=$nl seen=$nl
while read -r tag pid id look folder conf; do
  [ "$tag" = I ] || continue
  path=
  case $folder in -|.*|*[!0-9A-Za-z._-]*) ;; *) [ -f "$conf/projects/$folder/$id.jsonl" ] && path=$conf/projects/$folder/$id.jsonl ;; esac
  if [ -z "$path" ]; then
    for found in "$conf"/projects/*/"$id".jsonl; do
      [ -f "$found" ] && { [ -z "$path" ] || [ "$found" -nt "$path" ]; } && path=$found
    done
  fi
  [ -n "$path" ] || continue
  folder=\${path%/*}
  printf 'L %s %s %s\\n' "$pid" "$id" "\${folder##*/}"
  case $seen in *"$nl$path$nl"*) ;; *) seen="$seen$path$nl"; set -- "$@" "$path" ;; esac
  dir=\${path%.jsonl}/subagents
  case $look$subs in 1*"$nl$dir$nl"*|0*) ;; *) [ -d "$dir" ] && subs="$subs$dir$nl" ;; esac
done <<EOF
$procs
EOF
[ $# -gt 0 ] || exit 0

# Which transcripts to read, and from where: unchanged ones not at all, new or shrunk ones in
# full (up to a budget a look), grown ones from a little before the last read's end.
grown= full=
while read -r tag rest; do
  case $tag in
    Z|G) printf '%s %s\\n' "$tag" "$rest" ;;
    W) grown="$grown$rest$nl" ;;
    F) full="$full$rest$nl" ;;
  esac
done <<EOF
$(wc -c "$@" 2>/dev/null | awk -v known="$known" "$lib"'
  BEGIN { remember() }
  { size_and_path() }
  path !~ /[.]jsonl$/ { next }
  {
    id = name(path)
    if (!(id in bytes) || size < bytes[id]) {
      if (budget && budget + size > ${FULL_READ_BYTES}) next
      budget += size + 1
      print "Z " id " " size; print "G " id " *"; print "F " path
      next
    }
    print "Z " id " " size
    if (size > bytes[id]) { from = bytes[id] - ${SLACK - 1}; print "W " (from > 1 ? from : 1) " " path }
  }')
EOF

# What each grown transcript gained, ending a line that is still being written.
[ -n "$grown" ] && printf '%s' "$grown" | while read -r from path; do
  printf '\\n==> %s %s <==\\n' "$from" "$path"
  tail -c +"$from" "$path" 2>/dev/null
done | awk -v mark="$mark" "$lib $skip"'
  index($0, mark) && substr($0, length($0)) == "}" { last[file] = $0 }
  index($0, "\\"model\\":\\"") || index($0, "\\"requestedModel\\":\\"") { used = turn($0); if (used != "") { ran[file] = used; act[file] = doing($0) } }
  END { for (f in last) print "G " name(f) " + " last[f]; for (f in ran) { print "E " name(f) " " ran[f]; print "X " name(f) " " act[f] } }'
IFS=$nl
set -f
[ -n "$full" ] && LC_ALL=C grep -F "$mark" $full /dev/null 2>/dev/null | awk "$lib"'
  { i = index($0, ":{"); last[substr($0, 1, i - 1)] = substr($0, i + 1) }
  END { for (f in last) print "G " name(f) " * " last[f] }'
# The last turn of each transcript read in full: its end holds it, so only that is read again.
[ -n "$full" ] && tail -c ${TURN_TAIL_BYTES} $full /dev/null 2>/dev/null | awk "$lib"'
  BEGIN { FS = "\\n" }
  /^==> .* <==$/ { file = substr($0, 5, length($0) - 8); next }
  index($0, "\\"model\\":\\"") || index($0, "\\"requestedModel\\":\\"") { used = turn($0); if (used != "") { ran[file] = used; act[file] = doing($0) } }
  END { for (f in ran) { print "E " name(f) " " ran[f]; print "X " name(f) " " act[f] } }'
# The sub-agents of busy sessions that wrote lately, and which of them changed.
agents=
[ "$subs" != "$nl" ] && agents=$(find $subs -name 'agent-*.jsonl' -mmin -${QUIET_MINUTES} -exec wc -c {} + 2>/dev/null | awk -v known="$known" "$lib"'
  BEGIN { remember() }
  { size_and_path() }
  path !~ /\\/subagents\\/agent-[^\\/]*[.]jsonl$/ { next }
  {
    agent = name(path); session = path; sub(/\\/subagents\\/[^\\/]*$/, "", session)
    print "T " name(session) " " agent " " size
    if (agent in bytes && bytes[agent] == size) next
    print "C " path
    if (agent in bytes) next
    print "R " path
    meta = substr(path, 1, length(path) - 6) ".meta.json"
    if ((getline line < meta) > 0) print "M " agent " " line
    close(meta)
  }')
unset IFS
set +f

changed= new=
while read -r tag rest; do
  case $tag in
    T|M) printf '%s %s\\n' "$tag" "$rest" ;;
    C) changed="$changed$rest$nl" ;;
    R) new="$new$rest$nl" ;;
  esac
done <<EOF
$agents
EOF

IFS=$nl
set -f
# A sub-agent is done once its last message hands its report back or ends its turn, or is the
# answer to the hand-back (small even when the report is too long to read here), or once the
# user interrupts it. A message after that starts it again.
[ -n "$changed" ] && tail -c 65536 $changed /dev/null 2>/dev/null | awk "$lib"'
  BEGIN { FS = "\\n" }
  /^==> .* <==$/ { file = substr($0, 5, length($0) - 8); if (file != "/dev/null") last[file] = "run"; back = 0; cut = 1; next }
  cut { cut = 0; next }
  index($0, "\\"role\\":\\"assistant\\"") {
    back = index($0, "\\"name\\":\\"SubagentHandback\\"") > 0
    last[file] = (back || index($0, "\\"stop_reason\\":\\"end_turn\\"")) ? "done" : "run"
    next
  }
  index($0, "\\"role\\":\\"user\\"") {
    last[file] = (back || index($0, "\\"toolEndsTurn\\":true") || index($0, "[Request interrupted by user")) ? "done" : "run"
    back = 0
  }
  END { for (f in last) print "A " name(f) " " last[f] }'
[ -n "$new" ] && head -n 1 $new /dev/null 2>/dev/null | awk "$lib"'
  BEGIN { FS = "\\n" }
  /^==> .* <==$/ { file = substr($0, 5, length($0) - 8); next }
  file != "" && match($0, /"timestamp":"[^"]*"/) { print "B " name(file) " " substr($0, RSTART + 13, RLENGTH - 14); file = "" }'
unset IFS
set +f
`;

// What kind of machine it is and what it runs, for its icon. POSIX sh; prints two words: laptop,
// desktop or server, then macos, windows, a Linux distribution with a logo of its own (ubuntu,
// debian, arch, fedora, omarchy, unraid; else the one it is based on) or linux. A Mac with a battery is a laptop, any other a desktop;
// elsewhere the chassis type decides, and a machine that names none (a virtual one, a
// container) is a server unless it has a battery. Linux under Windows (WSL) is the Windows
// computer it runs on.
export const KIND = `os=linux
case $(uname -s 2>/dev/null) in
  Darwin)
    os=macos
    case $(sysctl -n hw.model 2>/dev/null) in
      MacBook*) kind=laptop ;;
      *) if pmset -g batt 2>/dev/null | grep -q InternalBattery; then kind=laptop; else kind=desktop; fi ;;
    esac ;;
  *)
    case $(uname -s 2>/dev/null) in MINGW*|MSYS*|CYGWIN*) os=windows ;; esac
    if grep -qi microsoft /proc/version 2>/dev/null; then os=windows
    elif [ "$os" = linux ] && [ -r /etc/os-release ]; then
      for id in $(. /etc/os-release 2>/dev/null; echo "$ID $ID_LIKE"); do
        case $id in
          ubuntu|debian|arch|fedora|omarchy) os=$id; break ;;
          unraid*) os=unraid; break ;;
        esac
      done
    fi
    case $(cat /sys/class/dmi/id/chassis_type 2>/dev/null) in
      8|9|10|11|14|30|31|32) kind=laptop ;;
      3|4|5|6|7|13|15|16|35|36) kind=desktop ;;
      17|23|25|28|29) kind=server ;;
      *) if ls /sys/class/power_supply/BAT* >/dev/null 2>&1; then kind=laptop; else kind=server; fi ;;
    esac ;;
esac
echo "$kind $os"
`;
export const KINDS = ["laptop", "desktop", "server"];
export const SYSTEMS = ["macos", "windows", "ubuntu", "debian", "arch", "fedora", "omarchy", "unraid", "linux"];
export const machineKind = output => KINDS.find(kind => kind === String(output ?? "").trim().split(/\s+/)[0]) ?? null;
export const machineOs = output => SYSTEMS.find(os => os === String(output ?? "").trim().split(/\s+/)[1]) ?? null;

// How busy a machine is, for its heading. POSIX sh; prints one line,
//   U <cpu %|-> <memory used> <memory> <pressure %|-> <disk used> <disk>   (sizes in bytes)
// CPU is the share busy over one second: on a Mac iostat's second report (its first is since
// boot), elsewhere /proc/stat read a second apart. Memory used is counted as herdr-stats and
// Activity Monitor count it on a Mac (app, wired and compressed), MemTotal less MemAvailable
// elsewhere; a Mac's memory pressure is what kern.memorystatus_level leaves free. The disk is
// the one / is on, and used is everything not available, as herdr-stats and Finder count it
// (on a Mac the other volumes sharing its container too). About 10 ms of work and a second of
// waiting; it changes nothing.
export const STATS = `PATH="$PATH:/usr/sbin:/sbin"
disk=$(df -kP / 2>/dev/null | awk 'NR == 2 && $(NF - 4) > 0 { printf "%.0f %.0f", ($(NF - 4) - $(NF - 2)) * 1024, $(NF - 4) * 1024 }')
case $(uname -s 2>/dev/null) in
  Darwin)
    cpu=$(iostat -n 0 -c 2 -w 1 2>/dev/null | awk 'END { if (NF >= 3 && $3 ~ /^[0-9]+$/) print 100 - $3; else print "-" }')
    set -- $(sysctl -n hw.memsize kern.memorystatus_level 2>/dev/null)
    vm_stat 2>/dev/null | awk -v cpu="\${cpu:--}" -v total="\${1:-0}" -v level="\${2:--}" -v disk="\${disk:-0 0}" '
      /page size of/ { for (i = 1; i < NF; i++) if ($i == "of") page = $(i + 1) }
      /^Anonymous pages:/ { app = $NF + 0 }
      /^Pages purgeable:/ { purge = $NF + 0 }
      /^Pages wired down:/ { wired = $NF + 0 }
      /^Pages occupied by compressor:/ { comp = $NF + 0 }
      END {
        used = (app - purge + wired + comp) * page
        if (used > total) used = total
        pressure = "-"
        if (level ~ /^[0-9]+$/ && level + 0 <= 100) pressure = 100 - level
        printf "U %s %.0f %.0f %s %s\\n", cpu, used, total, pressure, disk
      }' ;;
  Linux)
    { head -n 1 /proc/stat; sleep 1; head -n 1 /proc/stat; cat /proc/meminfo; } 2>/dev/null | awk -v disk="\${disk:-0 0}" '
      $1 == "cpu" { n++; busy[n] = $2 + $3 + $4 + $7 + $8 + $9; idle[n] = $5 + $6 }
      $1 == "MemTotal:" { total = $2 * 1024 }
      $1 == "MemAvailable:" { avail = $2 * 1024; seen = 1 }
      END {
        cpu = "-"
        d = busy[2] - busy[1] + idle[2] - idle[1]
        if (n == 2 && d > 0) cpu = sprintf("%.0f", (busy[2] - busy[1]) * 100 / d)
        if (!seen) total = avail = 0
        printf "U %s %.0f %.0f - %s\\n", cpu, total - avail, total, disk
      }' ;;
esac
`;
// A machine is asked this often while its heading shows; a reading older than STATS_STALE_MS
// is not shown (the machine stopped answering).
export const STATS_MS = 10000;
export const STATS_STALE_MS = 45000;
const share = n => Math.min(Math.max(n, 0), 100) / 100;
// { used, total } of memory or disk, or null when there is none to tell.
const part = (used, total) => Number.isFinite(total) && total > 0 && Number.isFinite(used) ? { used: Math.min(Math.max(used, 0), total), total } : null;
// What STATS printed: { cpu, used, total, pressure, disk: { used, total }, at } (cpu and pressure
// fractions of one or null, memory and disk null when it said none), or null when it said nothing.
export function parseStats(output, at = Date.now()) {
  const m = /^U (-|\d{1,3}) (\d{1,20}) (\d{1,20}) (-|\d{1,3})(?: (\d{1,20}) (\d{1,20}))?$/m.exec(String(output ?? ""));
  if (!m) return null;
  const memory = part(Number(m[2]), Number(m[3]));
  const reading = { cpu: m[1] === "-" ? null : share(Number(m[1])), used: memory?.used ?? null, total: memory?.total ?? null,
    pressure: m[4] === "-" ? null : share(Number(m[4])), disk: part(Number(m[5]), Number(m[6])), at };
  return reading.cpu === null && reading.total === null && !reading.disk ? null : reading;
}
// herdr-stats' snapshot of this computer (its file: herdr-stats/snapshot.json in the cache
// folder), when its sampler is running: the same figures, read rather than measured again.
// Null when it is missing, unreadable, of another version, or older than `fresh`.
export function snapshotStats(text, now = Date.now(), fresh = 5000) {
  let snap;
  try { snap = JSON.parse(text); } catch { return null; }
  if (snap?.v !== 1 || !Number.isFinite(snap.t) || Math.abs(now - snap.t) > fresh) return null;
  const fraction = n => Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : null;
  const memory = part(snap.mem?.used, snap.mem?.total);
  // Its disk is full by whatever isn't available, as this script counts it.
  const reading = { cpu: fraction(snap.cpu?.total), used: memory?.used ?? null, total: memory?.total ?? null,
    pressure: fraction(snap.mem?.pressure), disk: part(snap.disk?.total - snap.disk?.available, snap.disk?.total), at: snap.t };
  return reading.cpu === null && reading.total === null && !reading.disk ? null : reading;
}

// What each folder has changed since its last commit, and its branch's pull request. POSIX sh;
// the folders are the arguments, and each answer names its folder by its place among them.
// git is asked not to take its optional locks, so it never gets in the way of an agent's own
// commit. Only PULLS talks to the network, through the GitHub CLI, when that is installed.
export const CHANGES = `i=0
for dir; do
  i=$((i + 1))
  [ -d "$dir" ] || continue
  stat=$(GIT_OPTIONAL_LOCKS=0 git -C "$dir" diff --shortstat HEAD 2>/dev/null) || continue
  printf 'D %s %s\\n' "$i" "$stat"
done
`;
export const PULLS = `command -v gh >/dev/null 2>&1 || PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
command -v gh >/dev/null 2>&1 || exit 0
i=0
for dir; do
  i=$((i + 1))
  [ -d "$dir" ] || continue
  ( cd "$dir" 2>/dev/null && pull=$(gh pr view --json number,state,isDraft,url 2>/dev/null) && printf 'R %s %s\\n' "$i" "$pull" ) &
done
wait
`;
// folder → { files, added, removed }: zeros for a clean checkout, no entry for what isn't one.
export function parseChanges(output, folders) {
  const out = new Map();
  for (const line of String(output ?? "").split("\n")) {
    const m = /^D (\d+) ?(.*)$/.exec(line);
    const folder = m && folders[Number(m[1]) - 1];
    if (!folder) continue;
    const count = word => Number(new RegExp(`(\\d+) ${word}`).exec(m[2])?.[1] ?? 0);
    out.set(folder, { files: count("files? changed"), added: count("insertion"), removed: count("deletion") });
  }
  return out;
}
// folder → { number, state: "open" | "draft" | "merged" | "closed", url }.
export function parsePulls(output, folders) {
  const out = new Map();
  for (const line of String(output ?? "").split("\n")) {
    const m = /^R (\d+) (.+)$/.exec(line);
    const folder = m && folders[Number(m[1]) - 1];
    if (!folder) continue;
    let pull;
    try { pull = JSON.parse(m[2]); } catch { continue; }
    if (!Number.isInteger(pull?.number)) continue;
    const state = String(pull.state ?? "").toLowerCase();
    out.set(folder, { number: pull.number, state: state === "open" && pull.isDraft ? "draft" : ["open", "merged", "closed"].includes(state) ? state : "open", url: typeof pull.url === "string" ? pull.url : "" });
  }
  return out;
}

// Claude Code runs every Bash command (foreground or background) as
//   <shell> -c source …/shell-snapshots/snapshot-<shell>-….sh … && eval '<command>' < /dev/null && pwd -P >| …
const SNAPSHOT = /[\\/]shell-snapshots[\\/]snapshot-/;
const ID = /^[0-9A-Za-z-]+$/;
// A project folder's name, as Claude Code makes it from a path (no slashes, no "..").
const FOLDER = /^[0-9A-Za-z_-][0-9A-Za-z._-]*$/;

// ps's elapsed time, [[dd-]hh:]mm:ss, in seconds.
export function elapsed(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text ?? "");
  return m ? ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]) : 0;
}

// The command Claude Code was asked to run, unquoted from its eval '…' word. macOS's ps
// prints a newline in it as \012.
export function shellCommand(args) {
  args = args.replace(/\\012/g, "\n");
  const at = args.indexOf(" eval '");
  if (at < 0) return args.replace(/\s+/g, " ").trim();
  let out = "";
  let i = at + 6;
  while (i < args.length && args[i] !== " ") {
    const c = args[i];
    if (c === "'") {
      const end = args.indexOf("'", i + 1);
      if (end < 0) { out += args.slice(i + 1); break; }
      out += args.slice(i + 1, end);
      i = end + 1;
    } else if (c === "\"") {
      let j = i + 1;
      for (; j < args.length && args[j] !== "\""; j++) {
        if (args[j] === "\\" && j + 1 < args.length) j++;
        out += args[j];
      }
      i = j + 1;
    } else if (c === "\\") {
      out += args[i + 1] ?? "";
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

// Claude Code's own rule (it restores goals the same way on resume): the last goal_status
// record decides. Met, failed and cleared ("/goal clear" writes met) mean no goal.
// Undefined when the line can't be read (cut short, or still being written): no news.
export function goalOf(line) {
  let a;
  try { a = JSON.parse(line)?.attachment; } catch { return undefined; }
  if (a?.type !== "goal_status") return undefined;
  if (a.met || a.failed || typeof a.condition !== "string" || !a.condition.trim()) return null;
  return { condition: a.condition.trim(), check: a.sentinel ? "" : String(a.reason ?? "").trim() };
}

const text = (value, n = 200) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, n) : "";

// One machine's probe output. `read`: what earlier probes of that machine learned about each
// transcript, id → { bytes, goal, folder, model, effort } for a session, { bytes, state,
// started, meta } for a sub-agent. The result's `read` replaces it, and holds only what this probe saw.
export function parseProbe(output, at = Date.now(), read = new Map()) {
  const procs = new Map();
  const sessions = new Map();
  const logs = new Map();
  const folders = new Map();
  const sizes = new Map();
  const records = new Map();
  const full = new Set();
  const listed = new Map();
  const states = new Map();
  const starts = new Map();
  const metas = new Map();
  const turns = new Map();
  const steps = new Map();
  for (const line of String(output ?? "").split("\n")) {
    let m;
    if ((m = /^P\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line))) {
      procs.set(m[1], { pid: m[1], parent: m[2], started: at - elapsed(m[3]) * 1000, args: m[4] });
    } else if ((m = /^S (\d+) (.+)$/.exec(line))) {
      try { sessions.set(m[1], JSON.parse(m[2])); } catch { /* caught mid-write; next look */ }
    } else if ((m = /^L (\d+) (\S+) ?(\S*)$/.exec(line))) {
      logs.set(m[1], m[2]);
      if (m[3]) folders.set(m[2], m[3]);
    } else if ((m = /^Z (\S+) (\d+)$/.exec(line))) {
      sizes.set(m[1], Number(m[2]));
    } else if ((m = /^G (\S+) ([*+]) ?(.*)$/.exec(line))) {
      if (m[2] === "*") full.add(m[1]);
      if (m[3]) records.set(m[1], m[3]);
    } else if ((m = /^E (\S+) ([\w.:@[\]-]{1,80}) (-|[A-Za-z]{1,16})(?: (-|\d{1,12}))?$/.exec(line))) {
      turns.set(m[1], { model: m[2], effort: m[3] === "-" ? null : m[3].toLowerCase(), context: m[4] && m[4] !== "-" ? Number(m[4]) : null });
    } else if ((m = /^X (\S+) (.*)$/.exec(line))) {
      steps.set(m[1], activityOf(m[2]));
    } else if ((m = /^T (\S+) (\S+) (\d+)$/.exec(line))) {
      if (!listed.has(m[1])) listed.set(m[1], new Map());
      listed.get(m[1]).set(m[2], Number(m[3]));
    } else if ((m = /^A (\S+) (run|done)$/.exec(line))) {
      states.set(m[1], m[2]);
    } else if ((m = /^B (\S+) (\S+)$/.exec(line))) {
      const time = Date.parse(m[2]);
      if (Number.isFinite(time)) starts.set(m[1], time);
    } else if ((m = /^M (\S+) (.+)$/.exec(line))) {
      try { metas.set(m[1], JSON.parse(m[2])); } catch { /* not readable; described by its id */ }
    }
  }
  const next = new Map();
  const goals = new Map();
  const models = new Map();
  for (const [id, bytes] of sizes) {
    // A record that can't be read says nothing; a full read that found none clears the goal.
    let goal = read.get(id)?.goal ?? null;
    if (records.has(id)) {
      const found = goalOf(records.get(id));
      if (found !== undefined) goal = found;
    } else if (full.has(id)) {
      goal = null;
    }
    goals.set(id, goal);
    // Only a turn that was read says which model ran it: until the next one, the last stands.
    const { model = null, effort = null, context = null } = turns.get(id) ?? read.get(id) ?? {};
    // What that turn was doing comes with it, and stands with it.
    const activity = turns.has(id) ? steps.get(id) ?? null : read.get(id)?.activity ?? null;
    if (model) models.set(id, { model, effort, context, activity });
    next.set(id, { bytes, goal, folder: folders.get(id) ?? null, model, effort, context, activity });
  }
  const subagents = new Map();
  for (const [session, list] of listed) {
    const running = [];
    for (const [id, bytes] of list) {
      const before = read.get(id);
      const state = states.get(id) ?? before?.state ?? "done";
      const started = starts.get(id) ?? before?.started ?? at;
      const meta = metas.get(id) ?? before?.meta ?? null;
      next.set(id, { bytes, state, started, meta });
      if (state === "run") {
        running.push({ id, type: text(meta?.agentType, 60), description: text(meta?.description), background: meta?.requestShape === "background", started });
      }
    }
    subagents.set(session, running.sort((a, b) => a.started - b.started || a.id.localeCompare(b.id)));
  }
  return { procs, sessions, logs, goals, models, subagents, read: next, at };
}

// The probe's arguments: the foreground process IDs, then what is already read. Only plain
// numbers, ids and folder names go to the shell.
export function probeArgs(targets, read = new Map()) {
  return [
    ...new Set(targets.map(target => String(target.pid)).filter(pid => /^\d+$/.test(pid))),
    ...[...read].filter(([id, seen]) => ID.test(id) && Number.isSafeInteger(seen.bytes))
      .map(([id, seen]) => `${id}=${seen.bytes}${FOLDER.test(seen.folder ?? "") ? `@${seen.folder}` : ""}`),
  ];
}

// What a tool call is about, from the start of it: { tool, detail }, or null. The text is cut
// by bytes, so it may end inside a string, an escape or a character: whatever can't be read
// is dropped.
const ABOUT = ["description", "question", "command", "file_path", "pattern", "query", "url", "prompt", "skill", "subject"];
export function activityOf(slice) {
  const name = /"name":"([\w.:-]{1,100})"/.exec(slice ?? "")?.[1];
  if (!name) return null;
  let detail = "";
  for (const key of ABOUT) {
    const found = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)`).exec(slice)?.[1];
    if (!found) continue;
    try { detail = JSON.parse(`"${found.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, "")}"`); } catch { detail = ""; }
    detail = detail.replace(/�+$/, "");
    if (key === "file_path") detail = detail.split(/[\\/]/).pop();
    if (detail) break;
  }
  // "mcp__github__create_issue" → "create_issue".
  return { tool: name.split("__").pop(), detail: text(detail, 140) };
}

// What a claude command line says it runs with ("claude --model claude-opus-5-5"), or null.
// Only for a session whose transcript wasn't found: "/model" changes what a transcript says.
const flag = (args, name) => new RegExp(`\\s--${name}[=\\s]+([\\w.:@[\\]-]{1,80})(?=\\s|$)`).exec(args)?.[1] ?? null;
export function flagsOf(args) {
  if (!/^(?:\S*\/)?claude(?:\s|$)/.test(args ?? "") || !flag(args, "model")) return null;
  return { model: flag(args, "model"), effort: flag(args, "effort")?.toLowerCase() ?? null };
}

// A Codex run an agent started through a shell ("codex exec -m gpt-6.2-astra … -o out/review.md -"),
// or null. ps drops the quotes, so an inline prompt can't be told from other words: the title is
// the file it writes its answer to, else what it was asked to do.
// Options Codex takes before its subcommand that carry a value ("codex -m X exec").
const CODEX_VALUE = new Set(["-m", "--model", "-c", "--config", "-p", "--profile", "-C", "--cd", "-s", "--sandbox", "-a", "--ask-for-approval", "-i", "--image"]);
export function codexRun(args) {
  const all = (args ?? "").trim().split(/\s+/);
  if (!/^(?:\S*\/)?codex$/.test(all[0] ?? "")) return null;
  let at = 1;
  while (at < all.length && all[at].startsWith("-")) at += CODEX_VALUE.has(all[at]) ? 2 : 1;
  const command = all[at];
  if (!["exec", "e", "review"].includes(command)) return null;
  const words = [...all.slice(1, at), ...all.slice(at + 1)];
  const after = (...names) => {
    for (let i = 0; i < words.length; i++) {
      if (names.includes(words[i])) return words[i + 1] ?? null;
      const eq = names.find(name => name.startsWith("--") && words[i].startsWith(`${name}=`));
      if (eq) return words[i].slice(eq.length + 1);
    }
    return null;
  };
  const set = key => words.map((w, i) => words[i - 1] === "-c" || words[i - 1] === "--config" ? w : null)
    .find(w => w?.startsWith(`${key}=`))?.slice(key.length + 1).replace(/^["']|["']$/g, "") ?? null;
  const out = after("-o", "--output-last-message");
  const name = out?.split("/").pop().replace(/\.[^.]*$/, "").replace(/[-_]+/g, " ").trim();
  const review = command === "review";
  return {
    title: name ? `Codex ${review ? "review" : "run"}: ${name}` : review ? "Codex review" : "Codex run",
    model: (after("-m", "--model") ?? set("model"))?.slice(0, 40) ?? null,
    effort: set("model_reasoning_effort")?.toLowerCase().slice(0, 12) ?? null,
  };
}

// address → { at, session, goal, model, effort, shells, subagents, codex } for the terminals probed on one
// machine. targets: [{ address, pid }] with pid the terminal's foreground process: Claude
// Code itself, or a wrapper that started it. The nearest session under it is the agent's.
export function workOf(targets, probe) {
  const roots = new Map(targets.map(target => [String(target.pid), target.address]));
  const place = pid => {
    for (let p = pid, depth = 0; p && depth <= 4; p = probe.procs.get(p)?.parent, depth++) {
      if (roots.has(p)) return { root: p, depth };
    }
    return null;
  };
  const underShell = (pid, depth) => {
    for (let p = probe.procs.get(pid)?.parent, d = depth - 1; p && d > 0; p = probe.procs.get(p)?.parent, d--) {
      if (SNAPSHOT.test(probe.procs.get(p)?.args ?? "")) return true;
    }
    return false;
  };
  const underCodex = (pid, depth) => {
    for (let p = probe.procs.get(pid)?.parent, d = depth - 1; p && d > 0; p = probe.procs.get(p)?.parent, d--) {
      if (codexRun(probe.procs.get(p)?.args)) return true;
    }
    return false;
  };
  const found = new Map();
  for (const [pid, proc] of probe.procs) {
    const where = place(pid);
    if (!where) continue;
    const entry = found.get(where.root) ?? { pid: null, depth: Infinity, shells: [], codex: [], flags: null, flagsDepth: Infinity };
    found.set(where.root, entry);
    const flags = where.depth < entry.flagsDepth ? flagsOf(proc.args) : null;
    if (flags) Object.assign(entry, { flags, flagsDepth: where.depth });
    if ((probe.sessions.has(pid) || probe.logs.has(pid)) && where.depth < entry.depth) Object.assign(entry, { pid, depth: where.depth });
    // A snapshot shell anywhere under another one (below the agent) is that command's own work.
    if (where.depth > 0 && SNAPSHOT.test(proc.args) && !underShell(pid, where.depth)) {
      entry.shells.push({ text: shellCommand(proc.args), started: proc.started });
    }
    // Only one the agent started through its shell, and not one another Codex run started.
    const run = where.depth > 1 && underShell(pid, where.depth) && !underCodex(pid, where.depth) ? codexRun(proc.args) : null;
    if (run) entry.codex.push({ id: `codex-${pid}`, ...run, started: proc.started });
  }
  const out = new Map();
  for (const [root, entry] of found) {
    const session = probe.sessions.get(entry.pid);
    const id = probe.logs.get(entry.pid);
    // The last turn's, when its transcript was read; else what the command line asked for.
    const ran = (id && probe.models?.get(id)) || entry.flags;
    const read = (id && probe.models?.get(id)) || null;
    out.set(roots.get(root), {
      at: probe.at,
      session: session ? { status: typeof session.status === "string" ? session.status : null } : null,
      goal: (id && probe.goals.get(id)) ?? null,
      model: ran?.model ?? null,
      effort: ran?.effort ?? null,
      // Tokens of context its last turn was sent, and what that turn was doing, if it was read.
      context: read?.context ?? null,
      activity: read?.activity ?? null,
      // Claude Code's id for the session, to resume it by.
      id: id ?? null,
      shells: entry.shells.sort((a, b) => a.started - b.started),
      subagents: (id && probe.subagents.get(id)) ?? [],
      codex: entry.codex.sort((a, b) => a.started - b.started),
    });
  }
  return out;
}

// Agent rows to probe, by machine (null: this computer). Only plain numeric IDs are sent.
export function probeTargets(rows) {
  const out = new Map();
  for (const row of rows) {
    const pid = String(row.pid ?? "");
    if (row.kind !== "agent" || !row.available || !/^\d+$/.test(pid)) continue;
    if (!out.has(row.machine)) out.set(row.machine, []);
    out.get(row.machine).push({ address: row.address, pid });
  }
  return out;
}

// What a reading says, without times: redraw only when this changes.
export function signature(work) {
  return JSON.stringify([...work].sort(([a], [b]) => a.localeCompare(b)).map(([address, info]) =>
    [address, info.session?.status ?? null, info.goal?.condition ?? null, info.goal?.check ?? null, info.model ?? null, info.effort ?? null, info.context ?? null, info.activity?.tool ?? null, info.activity?.detail ?? null,
      info.shells.map(shell => shell.text), info.subagents.map(sub => [sub.id, sub.description]), (info.codex ?? []).map(run => run.id)]));
}
