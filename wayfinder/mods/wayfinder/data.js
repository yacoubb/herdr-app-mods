import { exec, home, appHome, readTextFile } from "herdr";

// The folder searched for maps: notes with `wayfinder: map` and `status: active`, their tickets in a
// `tickets/` folder beside them (the frontmatter contract is in RECIPE.md). Point it at your own vault.
export const ROOT = `${home()}/obsidian/Projects`;
const TYPES = new Set(["research", "prototype", "grilling", "task"]);
const STATUSES = new Set(["open", "claimed", "resolved", "out-of-scope"]);
export const CLOSED = new Set(["resolved", "out-of-scope"]);
// Only research is driven by the agent alone; a task can be either, so it is drawn as HITL.
export const AFK = new Set(["research"]);

const unquote = (v) => v.replace(/^(["'])(.*)\1$/, "$2");
const str = (v) => (Array.isArray(v) ? v[0] ?? "" : v ?? "");
const link = (v) => v.match(/^\[\[([^\]|#]+)/)?.[1].trim() ?? null;

/** The YAML subset the vault templates write: scalars, `[]`, `[a, b]` and indented `- item` lists. */
function parse(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { props: null, body: text };
  const props = {};
  let list = null;
  for (const line of m[1].split("\n")) {
    const item = line.match(/^\s+-\s*(.*)$/);
    if (item && list) { list.push(unquote(item[1].trim())); continue; }
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    const v = kv[2].trim();
    // An empty value may open a list; a scalar left empty reads as an empty list too.
    if (v === "") props[kv[1]] = list = [];
    else if (/^\[.*\]$/.test(v)) { props[kv[1]] = v.slice(1, -1).split(",").map(s => unquote(s.trim())).filter(Boolean); list = null; }
    else { props[kv[1]] = unquote(v); list = null; }
  }
  return { props, body: text.slice(m[0].length) };
}

const section = (body, name) =>
  body.match(new RegExp(`^## ${name}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m"))?.[1].trim() ?? "";

const lines = (r) => r.stdout.split("\n").filter(Boolean);

/** Active maps under the vault's Projects folder, by name. */
export async function listMaps() {
  const files = lines(await exec("rg", ["-l", "--glob", "*.md", "^wayfinder: map\\s*$", ROOT]));
  const maps = await Promise.all(files.map(async (file) => {
    const { props } = parse((await readTextFile(file)) ?? "");
    return { name: file.split("/").pop().slice(0, -3), file, folder: file.replace(/\/[^/]+$/, ""), status: str(props?.status) };
  }));
  return maps.filter(m => m.status === "active").sort((a, b) => a.name.localeCompare(b.name));
}

/** The map's tickets with their derived state: frontier, blocked, claimed, resolved or out-of-scope. */
export async function loadTickets(map) {
  const dir = `${map.folder}/tickets`;
  const files = lines(await exec("ls", [dir]).catch(() => ({ stdout: "" }))).filter(f => f.endsWith(".md"));
  const tickets = await Promise.all(files.map(async (f) => {
    const file = `${dir}/${f}`;
    const { props, body } = parse((await readTextFile(file)) ?? "");
    const p = props ?? {};
    const raw = Array.isArray(p.blocked_by) ? p.blocked_by : [p.blocked_by].filter(Boolean);
    const t = {
      name: f.slice(0, -3), file,
      type: str(p.wayfinder), n: Number(str(p.n)), status: str(p.status),
      claimedBy: str(p.claimed_by), resolved: str(p.resolved),
      blockedBy: raw.map(link).filter(Boolean),
      question: section(body, "Question"), answer: section(body, "Answer"),
      errors: [],
    };
    if (!props) t.errors.push("No frontmatter");
    if (!TYPES.has(t.type)) t.errors.push(`wayfinder: "${t.type}" is not a ticket type`);
    if (!STATUSES.has(t.status)) t.errors.push(`status: "${t.status}" is not a ticket status`);
    if (!Number.isFinite(t.n)) t.errors.push("n: not a number");
    if (raw.length > t.blockedBy.length) t.errors.push("blocked_by: every entry must be a [[wikilink]]");
    return t;
  }));
  const byName = new Map(tickets.map(t => [t.name, t]));
  for (const t of tickets) {
    const missing = t.blockedBy.filter(b => !byName.has(b));
    if (missing.length) t.errors.push(`blocked_by: no ticket named ${missing.join(", ")}`);
    // A missing blocker can't be closed, so it keeps blocking.
    t.openBlockers = t.blockedBy.filter(b => !CLOSED.has(byName.get(b)?.status));
    t.state = CLOSED.has(t.status) ? t.status
      : t.status === "claimed" ? "claimed"
      : t.openBlockers.length ? "blocked" : "frontier";
  }
  return tickets.sort((a, b) => (a.n || 0) - (b.n || 0));
}

const NODE_W = 168;
const LINE_H = 15;
const CHARS = 23;

/** Word-wraps a label to at most three lines of the node's width. */
export function wrap(text) {
  const out = [];
  for (const word of text.split(/\s+/)) {
    const last = out.length - 1;
    if (last >= 0 && (out[last] + " " + word).length <= CHARS) out[last] += " " + word;
    else out.push(word);
  }
  if (out.length > 3) out.splice(2, out.length, out.slice(2).join(" ").slice(0, CHARS - 1) + "…");
  return out;
}

const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i); return (h >>> 0).toString(36); };
const quote = (s) => `"${s.replace(/["\\]/g, "\\$&")}"`;

/**
 * Lays the tickets out with Graphviz. Herdr can't draw lines, so dot draws only the edges into an SVG
 * (nodes invisible) and returns each node's box in the same pixels; the mod draws the nodes over it.
 * One graph point is one logical pixel.
 */
export async function layoutGraph(tickets, edgeColor) {
  const shown = new Set(tickets.map(t => t.name));
  const ids = new Map(tickets.map((t, i) => [t.name, `n${i}`]));
  const size = (t) => 16 + wrap(`${t.n}  ${t.name}`).length * LINE_H;
  const dot = [
    "digraph {",
    `graph [rankdir=LR, bgcolor="transparent", pad=0.1, nodesep=0.12, ranksep=0.45];`,
    `node [shape=box, fixedsize=true, style=invis, label="", width=${NODE_W / 72}];`,
    `edge [color=${quote(edgeColor)}, arrowsize=0.6, penwidth=1.1];`,
    ...tickets.map(t => `${ids.get(t.name)} [height=${size(t) / 72}];`),
    ...tickets.flatMap(t => t.blockedBy.filter(b => shown.has(b)).map(b => `${ids.get(b)} -> ${ids.get(t.name)};`)),
    "}",
  ].join("\n");
  const key = hash(dot);
  const dir = `${appHome()}/mods/wayfinder/.cache`;
  // Hidden, so writing here doesn't reload the mod; older renders go first.
  await exec("sh", ["-c", 'mkdir -p "$1" && find "$1" -type f ! -name "$2.*" -delete', "sh", dir, key]);
  const r = await exec("sh", ["-c", 'printf %s "$1" | dot -Tsvg -o "$2.svg" -Tjson -o "$2.json"', "sh", dot, `${dir}/${key}`]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `dot exited ${r.code}`);
  const json = JSON.parse((await readTextFile(`${dir}/${key}.json`)) ?? "{}");
  const [, , bbW, bbH] = json.bb.split(",").map(Number);
  const PAD = 7.2;
  const nodes = new Map();
  for (const o of json.objects ?? []) {
    const t = tickets[Number(o.name.slice(1))];
    const [x, y] = o.pos.split(",").map(Number);
    const w = Number(o.width) * 72, h = Number(o.height) * 72;
    nodes.set(t.name, { x: PAD + x - w / 2, y: PAD + bbH - y - h / 2, w, h });
  }
  return { svg: `mods/wayfinder/.cache/${key}.svg`, width: bbW + 2 * PAD, height: bbH + 2 * PAD, nodes };
}
