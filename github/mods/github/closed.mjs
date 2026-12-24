// Run by node, not Herdr: prints the sessions that can be resumed, as [{ id, tool, title, folder, at }], Claude's with `record`, Codex's with `cwd`, `branch` and `repo`.
// Claude's are those with a PR record; Codex's are every interactive one, with the branch it started on.
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SINCE = Date.now() - 35 * 86_400_000;
const CHUNK = 128 * 1024;
const home = homedir();
const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

function ends(path) {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    const at = (from) => {
      const buffer = Buffer.alloc(Math.min(CHUNK, size));
      return buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, Math.max(0, from)));
    };
    return { head: at(0), tail: at(size - CHUNK) };
  } finally {
    closeSync(fd);
  }
}
const strings = (text, key) =>
  [...text.matchAll(new RegExp(`"${key}":("(?:\\\\.|[^"\\\\])*")`, 'g'))].map((match) => {
    try {
      return JSON.parse(match[1]);
    } catch {
      return '';
    }
  });
/** A deleted worktree resumes from its repository. */
const existing = (folder) => [folder, folder?.replace(/\/\.claude\/worktrees\/.*$/, '')].find((dir) => dir && existsSync(dir));

function recordOf(id) {
  try {
    return JSON.parse(readFileSync(join(home, '.claude/pr-sessions', `${id}.json`), 'utf8'));
  } catch {
    return undefined;
  }
}

function claude() {
  const projects = join(home, '.claude/projects');
  const wanted = new Set(list(join(home, '.claude/pr-sessions')).map((name) => name.replace(/\.json$/, '')));
  const found = [];
  // Claude finds a session only from the folder it was filed under, whose name is the path with its punctuation lost.
  const folders = new Map();
  for (const project of list(projects)) {
    for (const file of list(join(projects, project))) {
      const id = file.replace(/\.jsonl$/, '');
      if (id === file || !wanted.has(id)) continue;
      const path = join(projects, project, file);
      const { head, tail } = ends(path);
      for (const cwd of new Set([...strings(head, 'cwd'), ...strings(tail, 'cwd')])) folders.set(cwd.replace(/[^A-Za-z0-9]/g, '-'), cwd);
      const title = strings(tail, 'customTitle').at(-1) ?? strings(tail, 'aiTitle').at(-1) ?? strings(head, 'customTitle').at(-1) ?? strings(head, 'aiTitle').at(-1);
      found.push({ id, tool: 'claude', title: title || 'Claude session', project, record: recordOf(id), at: statSync(path).mtimeMs });
    }
  }
  return found.map(({ project, ...session }) => ({ ...session, folder: existing(folders.get(project)) }));
}

function codex() {
  const names = new Map();
  const index = join(home, '.codex/session_index.jsonl');
  for (const line of existsSync(index) ? readFileSync(index, 'utf8').split('\n') : []) {
    try {
      const { id, thread_name: name } = JSON.parse(line);
      names.set(id, name);
    } catch {}
  }
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/^rollout-.*\.jsonl$/.test(entry.name)) {
        const at = statSync(path).mtimeMs;
        if (at < SINCE) continue;
        const { head } = ends(path);
        // The first line can be longer than the chunk, so its fields are read as text.
        const meta = head.split('\n', 1)[0];
        if (!/"source":"cli"/.test(meta)) continue;
        const [id] = strings(meta, 'id');
        const [cwd] = strings(meta, 'cwd');
        const [branch] = strings(meta, 'branch');
        const repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(strings(meta, 'repository_url')[0] ?? '')?.[1];
        if (id && branch && repo) found.push({ id, tool: 'codex', title: names.get(id) || 'Codex session', cwd, folder: existing(cwd), branch, repo, at });
      }
    }
  };
  if (existsSync(join(home, '.codex/sessions'))) walk(join(home, '.codex/sessions'));
  return found;
}

process.stdout.write(JSON.stringify([...claude(), ...codex()].filter((session) => session.folder)));
