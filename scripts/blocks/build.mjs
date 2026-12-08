#!/usr/bin/env node
// Builds the sidebar's block icons: every program Herdr knows, as a card in its color with its
// mark on it, all with one finish (gradient, highlight, rim, edge, shadow). The finish is here,
// once; a program is only a mark and two colors (cards.json). Inspired by how Rex draws its
// "deck" icons; the drawing and the colors are our own.
//
//   node scripts/blocks/build.mjs [--preview <dir>]
//
// Reads Herdr's program table from the installed app and the marks from Herdr's home
// (icons/, my-icons/; HERDR_APP_HOME picks another). Writes mods/agent-sidebar/blocks/<key>.svg
// and mods/agent-sidebar/blocks.js, the list the sidebar draws from.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, copyFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const OUT = join(REPO, "mods", "agent-sidebar", "blocks");
const HOME = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const APP = process.env.HERDR_APP_BIN || "/Applications/Herdr.app/Contents/MacOS/Herdr";

// --- Colors --------------------------------------------------------------------------------
const hex = c => { c = c.replace("#", ""); if (c.length === 3) c = [...c].map(x => x + x).join(""); return [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16)); };
const css = ([r, g, b]) => "#" + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const mix = (a, b, t) => css(hex(a).map((v, i) => v + (hex(b)[i] - v) * t));
const lum = c => { const [r, g, b] = hex(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const WHITE = new Set(["#fff", "#ffffff", "white", "#fefefe", "#fdfdfd"]);

// --- The program table ---------------------------------------------------------------------
function programTable() {
  const out = {};
  const text = execFileSync("strings", ["-n", "8", APP], { encoding: "utf8", maxBuffer: 256 << 20 });
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*"([a-z0-9._+-]+)": (\{"name":.*\}),?\s*$/);
    if (!m || out[m[1]]) continue;
    try { out[m[1]] = JSON.parse(m[2]); } catch { /* not an entry */ }
  }
  if (Object.keys(out).length < 50) throw new Error("Herdr's program table was not found in " + APP);
  // The person's own programs (programs.json) on top.
  try {
    const own = JSON.parse(readFileSync(join(HOME, "programs.json"), "utf8")).programs ?? {};
    for (const [key, entry] of Object.entries(own)) out[key] = { ...(out[key] ?? {}), ...entry };
  } catch { /* none */ }
  return out;
}

// --- A mark, as SVG to nest in the card ----------------------------------------------------
function readSource(source) {
  const own = join(HERE, "glyphs", source + ".svg");
  if (existsSync(own)) return { text: readFileSync(own, "utf8") };
  const path = join(HOME, source);
  if (extname(path) === ".png") return { png: readFileSync(path).toString("base64") };
  return { text: readFileSync(path, "utf8") };
}

// The root's viewBox and the presentation attributes its children inherit.
const INHERITED = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "fill-rule", "clip-rule"];
function parse(svgText) {
  const root = svgText.match(/<svg\b([^>]*)>/i);
  if (!root) throw new Error("not an SVG");
  const attrs = {};
  for (const m of root[1].matchAll(/([a-zA-Z:-]+)\s*=\s*"([^"]*)"/g)) attrs[m[1]] = m[2];
  let inner = svgText.slice(root.index + root[0].length, svgText.lastIndexOf("</svg>"));
  inner = inner.replace(/<title>[\s\S]*?<\/title>|<desc>[\s\S]*?<\/desc>|<!--[\s\S]*?-->/g, "");
  const viewBox = attrs.viewBox ?? "0 0 " + parseFloat(attrs.width ?? 24) + " " + parseFloat(attrs.height ?? 24);
  return { attrs, inner, viewBox };
}

// Every color in the mark becomes the glyph's color. White over other colors is a cut-out in
// a colored logo: it becomes the card's color. Gradients and patterns become the glyph's color.
function recolor(inner, rootAttrs, glyph, card, white = null) {
  const colors = new Set([...inner.matchAll(/(?:fill|stroke|stop-color)\s*[:=]\s*"?\s*(#[0-9a-fA-F]{3,8}|white|black)/g)].map(m => m[1].toLowerCase()));
  const hasColor = [...colors].some(c => !WHITE.has(c));
  const to = value => {
    const v = value.trim().toLowerCase();
    if (v === "none" || v === "transparent") return value;
    if (WHITE.has(v) && hasColor) return white ?? card;
    return glyph;
  };
  inner = inner
    .replace(/\b(fill|stroke|stop-color)="([^"]*)"/g, (_, k, v) => k + '="' + to(v) + '"')
    .replace(/\b(fill|stroke|stop-color)\s*:\s*([^;"]+)/g, (_, k, v) => k + ":" + to(v));
  const attrs = {};
  for (const k of INHERITED) if (rootAttrs[k] != null) attrs[k] = (k === "fill" || k === "stroke") ? to(rootAttrs[k]) : rootAttrs[k];
  if (attrs.fill == null) attrs.fill = glyph;
  return { inner, attrs };
}

// Ids in a mark get a prefix, so they never meet the card's own.
const prefixIds = (inner, p) => inner
  .replace(/\bid="([^"]+)"/g, (_, id) => 'id="' + p + id + '"')
  .replace(/url\(#([^)]+)\)/g, (_, id) => "url(#" + p + id + ")")
  .replace(/(xlink:href|href)="#([^"]+)"/g, (_, k, id) => k + '="#' + p + id + '"');


// --- Where a mark is drawn -----------------------------------------------------------------
// Marks come in square boxes with room around them, more for a wide or short mark (Claude's sits
// in the middle third of its box). Each is cut to what it draws, so all fill the card alike.
// Curves are sampled, arcs taken through their centers. A mark that moves things (transform,
// use, image, text) keeps its own box.
function pathPoints(d, add) {
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, cmd = "", px = 0, py = 0;
  const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i++; };
  const num = () => { skip(); const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(d.slice(i)); if (!m) throw new Error("path"); i += m[0].length; return parseFloat(m[0]); };
  const flag = () => { skip(); const c = d[i++]; if (c !== "0" && c !== "1") throw new Error("path"); return c === "1"; };
  const cubic = (x0, y0, x1, y1, x2, y2, x3, y3) => { for (let k = 1; k <= 16; k++) { const t = k / 16, u = 1 - t; add(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3); } };
  const quad = (x0, y0, x1, y1, x2, y2) => { for (let k = 1; k <= 16; k++) { const t = k / 16, u = 1 - t; add(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2); } };
  const arc = (x1, y1, rx, ry, phi, large, sweep, x2, y2) => {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) { add(x2, y2); return; }
    const c = Math.cos(phi * Math.PI / 180), s = Math.sin(phi * Math.PI / 180);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, xp = c * dx + s * dy, yp = -s * dx + c * dy;
    const l = xp * xp / (rx * rx) + yp * yp / (ry * ry);
    if (l > 1) { rx *= Math.sqrt(l); ry *= Math.sqrt(l); }
    const sign = large === sweep ? -1 : 1;
    const q = Math.max(0, (rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp) / (rx * rx * yp * yp + ry * ry * xp * xp));
    const k = sign * Math.sqrt(q), cxp = k * rx * yp / ry, cyp = -k * ry * xp / rx;
    const cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
    let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
    for (let n = 1; n <= 24; n++) { const t = t1 + dt * n / 24; add(cx + rx * Math.cos(t) * c - ry * Math.sin(t) * s, cy + rx * Math.cos(t) * s + ry * Math.sin(t) * c); }
  };
  while (true) {
    skip();
    if (i >= d.length) break;
    if (/[a-zA-Z]/.test(d[i])) cmd = d[i++];
    else if (!cmd) throw new Error("path");
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase(), ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === "Z") { x = sx; y = sy; px = x; py = y; continue; }
    if (C === "M") { x = ox + num(); y = oy + num(); sx = x; sy = y; add(x, y); cmd = rel ? "l" : "L"; px = x; py = y; continue; }
    if (C === "L") { x = ox + num(); y = oy + num(); add(x, y); px = x; py = y; }
    else if (C === "H") { x = ox + num(); add(x, y); px = x; py = y; }
    else if (C === "V") { y = oy + num(); add(x, y); px = x; py = y; }
    else if (C === "C") { const a = ox + num(), b = oy + num(), c2 = ox + num(), d2 = oy + num(), e = ox + num(), f = oy + num(); cubic(x, y, a, b, c2, d2, e, f); px = c2; py = d2; x = e; y = f; }
    else if (C === "S") { const a = 2 * x - px, b = 2 * y - py, c2 = ox + num(), d2 = oy + num(), e = ox + num(), f = oy + num(); cubic(x, y, a, b, c2, d2, e, f); px = c2; py = d2; x = e; y = f; }
    else if (C === "Q") { const a = ox + num(), b = oy + num(), e = ox + num(), f = oy + num(); quad(x, y, a, b, e, f); px = a; py = b; x = e; y = f; }
    else if (C === "T") { const a = 2 * x - px, b = 2 * y - py, e = ox + num(), f = oy + num(); quad(x, y, a, b, e, f); px = a; py = b; x = e; y = f; }
    else if (C === "A") { const rx = num(), ry = num(), phi = num(), large = flag(), sweep = flag(), e = ox + num(), f = oy + num(); arc(x, y, rx, ry, phi, large, sweep, e, f); x = e; y = f; px = x; py = y; }
    else throw new Error("path");
  }
}
// A command letter may be followed by several sets of arguments: each set becomes a command of
// its own (after M, a line), then the path is measured.
function pathBox(d, add) {
  const parts = [];
  for (const m of d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g)) parts.push([m[1], m[2]]);
  const counts = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  let out = "";
  for (const [c, args] of parts) {
    const n = counts[c.toUpperCase()];
    if (!n) { out += c; continue; }
    const tokens = c.toUpperCase() === "A" ? arcTokens(args) : (args.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []);
    for (let k = 0; k < tokens.length; k += n) {
      const letter = k === 0 ? c : c === "M" ? "L" : c === "m" ? "l" : c;
      out += letter + tokens.slice(k, k + n).join(" ") + " ";
    }
  }
  pathPoints(out, add);
}
// Arc arguments, whose flags may run together ("a2 2 0 011 1").
function arcTokens(args) {
  const out = []; let i = 0, slot = 0;
  while (i < args.length) {
    while (i < args.length && /[\s,]/.test(args[i])) i++;
    if (i >= args.length) break;
    if (slot % 7 === 3 || slot % 7 === 4) { out.push(args[i++]); slot++; continue; }
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(args.slice(i));
    if (!m) break;
    out.push(m[0]); i += m[0].length; slot++;
  }
  return out;
}
const attrsOf = text => Object.fromEntries([...text.matchAll(/([a-zA-Z:-]+)\s*=\s*"([^"]*)"/g)].map(m => [m[1], m[2]]));
function drawnBox(inner, rootAttrs) {
  const body = inner.replace(/<(defs|clipPath|mask|linearGradient|radialGradient|pattern|filter|symbol)\b[\s\S]*?<\/\1>/g, "").replace(/<(defs|clipPath|mask)\b[^>]*\/>/g, "");
  if (/\btransform\s*=|<use\b|<image\b|<text\b/.test(body)) return null;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x, y) => { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); };
  const rootStroke = rootAttrs.stroke && rootAttrs.stroke !== "none" ? parseFloat(rootAttrs["stroke-width"] ?? 1) : 0;
  let stroke = rootStroke;
  try {
    for (const m of body.matchAll(/<(path|circle|ellipse|rect|line|polyline|polygon)\b([^>]*)>/g)) {
      const a = attrsOf(m[2]);
      if (a.stroke && a.stroke !== "none") stroke = Math.max(stroke, parseFloat(a["stroke-width"] ?? rootAttrs["stroke-width"] ?? 1));
      const n = k => parseFloat(a[k] ?? 0);
      if (m[1] === "path" && a.d) pathBox(a.d, add);
      else if (m[1] === "circle") { add(n("cx") - n("r"), n("cy") - n("r")); add(n("cx") + n("r"), n("cy") + n("r")); }
      else if (m[1] === "ellipse") { add(n("cx") - n("rx"), n("cy") - n("ry")); add(n("cx") + n("rx"), n("cy") + n("ry")); }
      else if (m[1] === "rect") { add(n("x"), n("y")); add(n("x") + n("width"), n("y") + n("height")); }
      else if (m[1] === "line") { add(n("x1"), n("y1")); add(n("x2"), n("y2")); }
      else if (a.points) { const p = a.points.trim().split(/[\s,]+/).map(parseFloat); for (let k = 0; k + 1 < p.length; k += 2) add(p[k], p[k + 1]); }
    }
  } catch { return null; }
  if (!Number.isFinite(box[0]) || box[2] - box[0] <= 0 || box[3] - box[1] <= 0) return null;
  const pad = stroke / 2;
  return [box[0] - pad, box[1] - pad, box[2] - box[0] + 2 * pad, box[3] - box[1] + 2 * pad];
}

// --- The finish ----------------------------------------------------------------------------
// A 9:7 block: a card 33.5 x 25.5 in a 36 x 28 box; the rest is room for its shadow.
const W = 36, H = 28;
const CARD = { x: 1.25, y: 1, w: 33.5, h: 25.5, r: 7.25 };
// Where the mark goes: at most this wide and high, centered a little above the middle (the
// shadow below makes the middle look low).
const MARK = { w: 17, h: 13.5, cx: 18, cy: 13.5 };

function block({ card, glyph, mark, keep, bleed, white, scale = 1 }) {
  const light = lum(card) > 0.55;
  const dark = lum(card) < 0.03;
  const top = mix(card, "#ffffff", light ? 0.5 : dark ? 0.2 : 0.16);
  const bottom = mix(card, "#000000", light ? 0.06 : 0.12);
  const edge = light ? "#000000" : mix(card, "#000000", 0.55);
  const edgeOpacity = light ? 0.16 : 0.55;
  const rimTop = light ? 0.9 : dark ? 0.3 : 0.42;
  const rimBottom = light ? 0.3 : 0.05;
  const glyphShadow = light ? 0.1 : 0.28;
  const w = MARK.w * scale, h = MARK.h * scale;
  const x = MARK.cx - w / 2, y = MARK.cy - h / 2;
  const { x: cx, y: cy, w: cw, h: ch, r } = CARD;
  let body;
  // Full bleed: a logo that is a whole app icon (its own background) fills the card, cut to its
  // shape; the finish goes on top of it.
  if (bleed) {
    const { attrs, inner, viewBox } = parse(mark.text);
    const g = INHERITED.filter(k => attrs[k] != null).map(k => k + '="' + attrs[k] + '"').join(" ");
    body = null;
    var art = '<clipPath id="card"><rect x="' + cx + '" y="' + cy + '" width="' + cw + '" height="' + ch + '" rx="' + r + '"/></clipPath>';
    var full = '<g clip-path="url(#card)"><svg x="' + cx + '" y="' + cy + '" width="' + cw + '" height="' + ch + '" viewBox="' + viewBox + '" preserveAspectRatio="xMidYMid slice"><g ' + g + ">" + prefixIds(inner, "m-") + "</g></svg></g>";
  } else if (mark.png) {
    body = '<image x="' + x.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + w.toFixed(2) + '" height="' + h.toFixed(2) + '" preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,' + mark.png + '"/>';
  } else {
    const { attrs, inner, viewBox } = parse(mark.text);
    const drawn = keep ? { inner, attrs: Object.fromEntries(INHERITED.filter(k => attrs[k] != null).map(k => [k, attrs[k]])) } : recolor(inner, attrs, glyph, card, white);
    const g = Object.entries(drawn.attrs).map(([k, v]) => k + '="' + v + '"').join(" ");
    // Cut to what it draws, inside its own box: what lies outside that was never meant to show.
    const own = viewBox.trim().split(/[\s,]+/).map(Number);
    let cut = drawnBox(inner, attrs);
    if (cut && own.length === 4) {
      const x0 = Math.max(cut[0], own[0]), y0 = Math.max(cut[1], own[1]);
      const x1 = Math.min(cut[0] + cut[2], own[0] + own[2]), y1 = Math.min(cut[1] + cut[3], own[1] + own[3]);
      cut = x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
    }
    const box = cut ? cut.map(v => +v.toFixed(3)).join(" ") : viewBox;
    body = '<svg x="' + x.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + w.toFixed(2) + '" height="' + h.toFixed(2) + '" viewBox="' + box + '" preserveAspectRatio="xMidYMid meet"><g ' + g + ">" + prefixIds(drawn.inner, "m-") + "</g></svg>";
  }
  const rect = (inset, extra) => '<rect x="' + (cx + inset) + '" y="' + (cy + inset) + '" width="' + (cw - 2 * inset) + '" height="' + (ch - 2 * inset) + '" rx="' + (r - inset) + '" ' + extra + "/>";
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '">',
    "<defs>",
    '<linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + top + '"/><stop offset=".55" stop-color="' + card + '"/><stop offset="1" stop-color="' + bottom + '"/></linearGradient>',
    '<radialGradient id="glow" cx=".5" cy="0" r=".9"><stop offset="0" stop-color="#ffffff" stop-opacity="' + (light ? 0.5 : 0.26) + '"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>',
    '<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="' + rimTop + '"/><stop offset=".5" stop-color="#ffffff" stop-opacity="' + (rimBottom + 0.04) + '"/><stop offset="1" stop-color="#ffffff" stop-opacity="' + rimBottom + '"/></linearGradient>',
    '<filter id="drop" x="-10%" y="-10%" width="120%" height="135%"><feDropShadow dx="0" dy=".7" stdDeviation=".55" flood-color="#000000" flood-opacity=".38"/></filter>',
    '<filter id="emboss" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy=".45" stdDeviation=".3" flood-color="#000000" flood-opacity="' + glyphShadow + '"/></filter>',
    bleed ? art : "",
    "</defs>",
    rect(0, 'fill="url(#fill)" filter="url(#drop)"'),
    bleed ? full : "",
    rect(0, 'fill="url(#glow)"'),
    rect(0.4, 'fill="none" stroke="url(#rim)" stroke-width=".7"'),
    rect(0, 'fill="none" stroke="' + edge + '" stroke-opacity="' + edgeOpacity + '" stroke-width=".5"'),
    body ? '<g filter="url(#emboss)">' + body + "</g>" : "",
    "</svg>",
  ].join("\n") + "\n";
}

// --- Build ---------------------------------------------------------------------------------
const cards = JSON.parse(readFileSync(join(HERE, "cards.json"), "utf8"));
delete cards._doc;
const table = programTable();
const entries = {};
for (const [key, p] of Object.entries(table)) if (p.icon) entries[key] = { name: p.name, source: p.icon, card: p.tint && p.tile && p.tile !== "#1c1d21" ? p.tile : null, glyph: p.tint && p.color ? p.color : "#ffffff" };
for (const [key, c] of Object.entries(cards)) entries[key] = { ...(entries[key] ?? { glyph: "#ffffff" }), ...c };

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const built = [], skipped = [];
for (const [key, e] of Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))) {
  if (!e.source) { skipped.push(key + " (no mark)"); continue; }
  if (!e.card) { skipped.push(key + " (no card color: add it to cards.json)"); continue; }
  let mark;
  try { mark = readSource(e.source); } catch (err) { skipped.push(key + " (" + err.message + ")"); continue; }
  const svg = block({ card: e.card, glyph: e.glyph ?? "#ffffff", mark, keep: Boolean(e.keep), bleed: Boolean(e.bleed), white: e.white ?? null, scale: e.scale ?? 1 });
  // The name carries a hash of the drawing: Herdr keeps an image by its path until it restarts,
  // so a block drawn again needs a new name to show.
  const file = key + "." + createHash("sha256").update(svg).digest("hex").slice(0, 8) + ".svg";
  writeFileSync(join(OUT, file), svg);
  built.push({ key, file, name: e.name ?? key, card: e.card });
}
for (const f of ["LICENSE-Lucide.txt", "LICENSE-LobeHub.txt", "LICENSE-oh-my-pi.txt"]) if (existsSync(join(HOME, "icons", f))) copyFileSync(join(HOME, "icons", f), join(OUT, f));
writeFileSync(join(OUT, "NOTICE.md"), [
  "# Block icons",
  "",
  "Generated by scripts/blocks/build.mjs: a card in the program's color, its mark on it, one finish for all.",
  "",
  "- The marks are Herdr's program icons: Simple Icons (https://simpleicons.org, CC0 1.0), Lucide",
  "  (https://lucide.dev, ISC: LICENSE-Lucide.txt), LobeHub icons (MIT: LICENSE-LobeHub.txt), oh-my-pi",
  "  (MIT: LICENSE-oh-my-pi.txt) and the agents' own marks. The shell and browser marks are drawn here.",
  "- Brands are their owners' trademarks; these licenses grant no trademark rights.",
  "",
].join("\n"));
writeFileSync(join(REPO, "mods", "agent-sidebar", "blocks.js"), [
  "// Generated by scripts/blocks/build.mjs: the programs that have a block icon, and its file in blocks/.",
  "// Do not edit by hand: change scripts/blocks/cards.json and build again.",
  "export const BLOCKS = new Map(" + JSON.stringify(built.map(b => [b.key, b.file])) + ");",
  "",
].join("\n"));

const at = process.argv.indexOf("--preview");
if (at > 0) {
  const dir = process.argv[at + 1];
  mkdirSync(dir, { recursive: true });
  const cell = (b, size) => '<img src="file://' + join(OUT, b.file) + '" style="height:' + size + 'px">';
  const sheet = (bg, fg, title) => '<section style="background:' + bg + ";color:" + fg + '"><h2>' + title + '</h2><div class="grid">' + built.map(b => "<figure>" + cell(b, 40) + '<div class="small">' + cell(b, 16) + cell(b, 24) + "</div><figcaption>" + b.name + "</figcaption></figure>").join("") + "</div></section>";
  writeFileSync(join(dir, "blocks.html"), "<!doctype html><meta charset=utf-8><title>Block icons</title><style>body{margin:0;font:12px -apple-system,system-ui}section{padding:16px 20px}h2{font-weight:600;font-size:14px;margin:0 0 12px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:12px 8px}figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:5px}.small{display:flex;gap:6px;align-items:center}figcaption{opacity:.75;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:96px}</style>" + sheet("#17181b", "#e8e8ea", "On Herdr's dark") + sheet("#f4f4f5", "#18181b", "On light") + "</html>");
}
console.log("built " + built.length + " blocks" + (skipped.length ? "; skipped: " + skipped.join(", ") : ""));
