#!/usr/bin/env node
// gh-panel: the GitHub panel's Me and Reviews tabs as text, for agents, and what they may change in it. Run by node, not Herdr.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configure, howToRefer } from './config.js';
import { GROUPINGS, age, fetchList, identityOf, isStarred, pinStarred, sectionsOf, splitTitle, stacksOf, withStar } from './lists.js';
import { parseReference } from './refs.js';
import { DID, closedWork, workOn } from './work.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG = process.env.GH_PANEL_CONFIG ?? join(HERE, 'config.json');
try {
  configure(existsSync(CONFIG) ? readFileSync(CONFIG, 'utf8') : null);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const USAGE = `gh-panel: the person's GitHub panel (Herdr) as text, and what can be changed in it.

  gh-panel me [words…]        their open PRs, by stack, under the panel's sections, starred ones first
  gh-panel reviews [words…]   PRs they are asked to review or have reviewed
  gh-panel current            the PR open in the panel's PR tab

  gh-panel star <PR…>         pin to the top of its tab; a PR in a stack stars the whole stack
  gh-panel unstar <PR…>
  gh-panel group <me|reviews> <status|date|assignee>   how the tab is grouped (assignee: reviews only)
  gh-panel refresh [me|reviews]   make the panel show GitHub as it is now (about 10 s), both tabs by default

  <PR> is a PR or stack URL, ${howToRefer()}.
  Words narrow the list: each must appear in the PR's author, assignee, repo, #number, title, ticket or branch.
  --live   read GitHub now (about 10 s). Done anyway when the list is over 10 minutes old.

CI and review state are as old as the first line says. For the PR itself, use gh pr view / gh pr diff.`;
const STALE_AFTER = 10 * 60_000;
const PANEL = process.env.GH_PANEL_STORE ?? join(HERE, '../../data/github/store.json');
// The panel alone writes its store; it watches this folder for what is changed or fetched here (shared.js).
const SHARED = process.env.GH_PANEL_SHARED ?? join(HERE, '../../data/github-shared');
const RECORDS = join(homedir(), '.claude/pr-sessions');

const exec = (command, args, { timeout = 60_000 } = {}) =>
  new Promise((resolve) =>
    execFile(command, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ code: error ? 1 : 0, stdout, stderr: stderr || (error?.message ?? '') }),
    ),
  );
const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const json = async (command, args) => {
  const { code, stdout } = await exec(command, args, { timeout: 15_000 });
  return code === 0 ? JSON.parse(stdout) : null;
};
const panel = (name) => JSON.parse(readJson(PANEL)?.[name] ?? 'null');
const shared = (name) => readJson(join(SHARED, `${name}.json`));

function share(name, value) {
  const path = join(SHARED, `${name}.json`);
  mkdirSync(SHARED, { recursive: true });
  // Renamed into place, so the panel never reads half a file.
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(value));
  renameSync(`${path}.${process.pid}`, path);
}
/** The panel has written no shared file until something is first changed. */
const prefs = () => ({ stars: panel('stars') ?? [], grouping: panel('grouping') ?? {}, ...shared('prefs') });

const newest = (tab) => [panel(`list-${tab}`), shared(tab)].filter(Boolean).sort((a, b) => b.at - a.at)[0];
const fetchTab = async (tab) => {
  const started = Date.now();
  return { ...(await fetchList(exec, tab, newest(tab)?.prs)), started, at: Date.now() };
};

/** The newest list known, read from GitHub when that is too old: `{ list, warning }`. */
async function listOf(tab, isLive) {
  const known = newest(tab);
  if (known && !isLive && Date.now() - known.at < STALE_AFTER) return { list: known };
  try {
    const list = await fetchTab(tab);
    try {
      share(tab, list);
    } catch {
      // A sandbox may refuse the write; the next call fetches again.
    }
    return { list };
  } catch (error) {
    if (!known) throw error;
    return { list: known, warning: `GitHub could not be read, so this is the last known list: ${error.message}` };
  }
}

/** Finds the sessions behind PRs the way the panel does; null when Herdr can't be asked. */
async function sessionFinder() {
  const [live, index] = await Promise.all([json('hc', ['ls', '--json']), json('node', [join(HERE, 'closed.mjs')])]);
  if (!live) return null;
  const terminals = (await Promise.all((live.terminals ?? live).map((one) => json('hc', ['get', one.address, '--json'])))).filter(Boolean);
  const branches = new Map();
  await Promise.all(
    [...new Set(terminals.map((one) => one.cwd))].map(async (cwd) => {
      branches.set(cwd, (await exec('git', ['-C', cwd, 'branch', '--show-current'], { timeout: 5000 })).stdout.trim());
    }),
  );
  const codexIn = new Map((index ?? []).filter((one) => one.tool === 'codex').sort((a, b) => a.at - b.at).map((one) => [one.cwd, one]));
  const open = [];
  const records = new Map();
  const isLive = new Set();
  for (const terminal of terminals) {
    const claude = terminal.labels?.['claude.session'];
    const codex = !claude && /codex/i.test(terminal.status?.app) ? codexIn.get(terminal.cwd) : null;
    if (!claude && !codex) continue;
    isLive.add(claude ?? codex.id);
    if (claude) records.set(claude, readJson(join(RECORDS, `${claude}.json`)));
    open.push({
      address: terminal.address,
      claude,
      cwd: terminal.cwd,
      branch: codex?.branch ?? branches.get(terminal.cwd),
      repo: codex?.repo,
      name: terminal.labels?.where ?? terminal.name ?? terminal.address,
      status: terminal.status?.state ?? 'idle',
    });
  }
  const closed = closedWork(index ?? []);
  return (prs) => workOn(prs, open, records, closed, isLive);
}

function sessionLines(work, indent) {
  const open = work.filter((one) => !one.session.isClosed);
  const line = ({ session, did, pr }) =>
    session.isClosed
      ? `${indent}closed ${session.tool} session "${session.name}" ${DID[did][1]} #${pr.number} (id ${session.id})`
      : `${indent}session "${session.name}" ${DID[did][1]} #${pr.number}, ${session.status} (hc terminal ${session.address})`;
  return (open.length ? open.slice(0, 3) : work.slice(0, 1)).map(line);
}

function prLine(pr, indent, me) {
  const { text, tickets } = splitTitle(pr);
  const jobs = pr.jobs;
  const state = [
    jobs?.running.length ? `CI running ${jobs.done}/${jobs.total}` : pr.ci === 'passed' ? 'CI passed' : pr.ci === 'none' ? 'no CI' : '',
    jobs?.failed.length ? `CI failed: ${jobs.failed.map((job) => job.name).join(', ')}` : '',
    ...pr.labels.map((label) => label.text),
  ].filter(Boolean);
  const by = pr.author.login === me ? '' : `by ${pr.author.name}${pr.author.name === pr.author.login ? '' : ` (${pr.author.login})`}, `;
  return `${indent}${pr.url} ${text}${tickets.length ? ` [${tickets.join(', ')}]` : ''}\n${indent}  ${by}updated ${age(pr.updatedAt)} ago: ${state.join('; ')}`;
}

const searchable = (pr) => `${identityOf(pr)} ${pr.url}`.toLowerCase();

function groupLines({ prs }, matches, sessionsOn, me) {
  const shown = prs.filter(matches);
  const isStack = prs.length > 1;
  const number = prs.find((pr) => pr.stack)?.stack;
  const link = number ? `, ${prs[0].url.replace(/\/pull\/\d+$/, `/stack/${number}`)}` : '';
  const count = shown.length < prs.length ? `${shown.length} of its ${prs.length} PRs match` : `${prs.length} PRs, bottom first`;
  return [
    ...(isStack ? [`Stack in ${prs[0].repo}: ${count}${link}`] : []),
    ...shown.map((pr) => prLine(pr, isStack ? '  ' : '', me)),
    ...sessionLines(sessionsOn?.(isStack ? prs : shown) ?? [], '  '),
  ];
}

async function printList(tab, words, isLive) {
  const [{ list, warning }, sessionsOn] = await Promise.all([listOf(tab, isLive), sessionFinder()]);
  const matches = (pr) => words.every((word) => (/^#\d+$/.test(word) ? `#${pr.number}` === word : searchable(pr).includes(word)));
  const total = list.prs.filter(matches).length;
  const out = [`${tab === 'me' ? 'Me' : 'Reviews'}: ${words.length ? `${total} of ` : ''}${list.prs.length} PRs, read from GitHub ${age(new Date(list.at).toISOString())} ago`];
  if (warning) out.push(warning);
  if (!sessionsOn) out.push('Sessions not shown: Herdr (hc) could not be reached.');
  if (!total && words.length) out.push(`Nothing matches "${words.join(' ')}". People here: ${[...new Set(list.prs.map((pr) => pr.author.login))].sort().join(', ')}`);
  for (const section of pinStarred(sectionsOf(tab, list), prefs().stars)) {
    const groups = section.groups.filter((group) => group.prs.some(matches));
    if (!groups.length) continue;
    out.push('', `## ${section.name}`);
    for (const group of groups) out.push(...groupLines(group, matches, sessionsOn, list.me));
  }
  console.log(out.join('\n'));
}

async function printCurrent(isLive) {
  const ref = parseReference(panel('recent')?.[0]);
  if (!ref) throw new Error("No PR has been opened in the panel's PR tab.");
  const tab = ['me', 'reviews'].find((name) => panel(`list-${name}`)?.prs.some((pr) => pr.key === ref.key));
  console.log(`${panel('view') === 'pr' ? 'Open in the PR tab' : 'Last opened in the PR tab (another tab is showing)'}: ${ref.url}`);
  if (!tab) return console.log('It is in neither the Me nor the Reviews tab.');
  const { list } = await listOf(tab, isLive);
  const prs = stacksOf(list.prs).find((stack) => stack.some((pr) => pr.key === ref.key));
  if (prs?.length > 1) console.log(`Stack, bottom first: ${prs.map((pr) => `#${pr.number}`).join(', ')}`);
  await printList(tab, [`#${ref.number}`, ref.repo.toLowerCase()], false);
}

const TABS = { me: 'Me', reviews: 'Reviews' };
const howTo = (problem) => new Error(`${problem}\n\n${USAGE}`);

/** The listed stack or single PR a reference names, as `{ tab, prs }`. One opened since the last read is looked for on GitHub. */
async function findGroup(word) {
  const ref = parseReference(word);
  if (!ref) throw howTo(`"${word}" is not a PR.`);
  const isIt = (pr) => pr.key === ref.key || (pr.stack === Number(ref.number) && pr.key.startsWith(`${ref.owner}/${ref.repo}/`));
  const findIn = (lists) => {
    for (const [tab, list] of lists) {
      const prs = stacksOf(list?.prs ?? []).find((stack) => stack.some(isIt));
      if (prs) return { tab, prs };
    }
    return null;
  };
  const tabs = Object.keys(TABS);
  const found =
    findIn(tabs.map((tab) => [tab, newest(tab)])) ??
    findIn(await Promise.all(tabs.map(async (tab) => [tab, (await listOf(tab, true)).list])));
  if (found) return found;
  throw new Error(`${ref.repo}#${ref.number} is in neither the Me nor the Reviews tab, so it can't be starred.`);
}

async function star(words, isOn) {
  if (!words.length) throw howTo('Name at least one PR.');
  // All are found before any is changed.
  const groups = [];
  for (const word of words) groups.push(await findGroup(word));
  for (const { tab, prs } of groups) {
    const { stars, ...rest } = prefs();
    const was = isStarred(prs, stars);
    share('prefs', { ...rest, stars: withStar(stars, prs, isOn) });
    const what = `${prs[0].repo} ${prs.length > 1 ? `stack ${prs.map((pr) => `#${pr.number}`).join(', ')}` : `#${prs[0].number}`}`;
    console.log(`${was === isOn ? 'Already ' : ''}${isOn ? 'starred' : 'not starred'} in ${TABS[tab]}: ${what}`.replace(/^./, (c) => c.toUpperCase()));
  }
}

function group([tab, by, ...extra]) {
  const id = by === 'assignee' ? 'person' : by;
  if (!TABS[tab] || extra.length || !GROUPINGS[tab].some(([one]) => one === id)) throw howTo('Say which tab, and a grouping it has.');
  const now = prefs();
  share('prefs', { ...now, grouping: { ...now.grouping, [tab]: id } });
  console.log(`${TABS[tab]} is grouped by ${by}.`);
}

async function refresh(words) {
  if (words.length > 1 || (words[0] && !TABS[words[0]])) throw howTo('refresh takes me, reviews or nothing.');
  await Promise.all(
    (words.length ? words : Object.keys(TABS)).map(async (tab) => {
      const list = await fetchTab(tab);
      share(tab, list);
      console.log(`${TABS[tab]} refreshed: ${list.prs.length} PRs.`);
    }),
  );
}

const args = process.argv.slice(2);
const isLive = args.includes('--live');
const [command, ...words] = args.filter((arg) => arg !== '--live');
try {
  if (words.some((word) => word.startsWith('--'))) throw new Error(`Unknown option ${words.find((word) => word.startsWith('--'))}\n\n${USAGE}`);
  if (command === 'me' || command === 'reviews') await printList(command, words.flatMap((word) => word.toLowerCase().split(/\s+/)).filter(Boolean), isLive);
  else if (command === 'current') await printCurrent(isLive);
  else if (command === 'star' || command === 'unstar') await star(words, command === 'star');
  else if (command === 'group') group(words);
  else if (command === 'refresh') await refresh(words);
  else {
    console.log(USAGE);
    if (command && !['help', '-h', '--help'].includes(command)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
