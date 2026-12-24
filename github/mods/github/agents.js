// Which open sessions work on a PR: what each recorded doing (the Claude mod github-links writes one file
// per session), and whichever agent sits on the PR's branch, which covers Codex.
import { div, svg } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { appHome, exec, home, panes, readTextFile, run, spaces, terminals, watchFolder } from 'herdr';
import { colors, themed } from './colors.js';
import { config, reviewFolder } from './config.js';
import { age } from './lists.js';
import { shortRef, parseReference } from './refs.js';
import { CLAUDE_LABEL, sessions } from './sessions.js';
import { DID, closedWork, workOn } from './work.js';

const STATUS = themed(() => ({
  working: [colors.green, 'working'],
  blocked: [colors.orange, 'waiting for you'],
  done: [colors.cyan, 'finished'],
  idle: [colors.muted, 'idle'],
}));
const SHOWN = 2;
const INDEX_EVERY = 300_000;
// Without a folder, Codex stops to ask what to do about a worktree that is gone.
const resumeCommand = ({ tool, id, cwd, folder }) =>
  config.resume[tool].replaceAll('{id}', id) + (tool === 'codex' && cwd !== folder ? ` -C '${folder}'` : '');
const REVIEWS = 'reviews-started';
const FORGET_REVIEWS = 7 * 86_400_000;
const isCodex = (terminal) => /codex/i.test(`${terminal.program?.key} ${terminal.program?.name} ${terminal.agent}`);

export class Agents {
  constructor() {
    this.records = new Map();
    this.closed = new Map();
    this.codexIn = new Map();
    this.expanded = new Set();
    this.resuming = new Set();
    // The PRs each terminal was started to review, `{ terminal: { key: when } }`, known before the session records its review.
    this.reviews = JSON.parse(localStorage.getItem(REVIEWS) ?? '{}');
    this.starting = new Set();
    this.error = null;
    this.folder = `${home()}/.claude/pr-sessions`;
  }

  start(cx) {
    const follow = async (cx) => {
      for (;;) {
        await this.read(cx);
        try {
          await watchFolder(this.folder);
        } catch {
          // The folder appears with the first recorded session.
          await cx.sleep(30_000);
        }
      }
    };
    cx.spawn(follow);
    // A resumed or cleared session changes its label, not its file.
    cx.timer.every(5000, (cx) => {
      if (this.ids().some((id) => !this.records.has(id))) cx.spawn((cx) => this.read(cx));
      const open = terminals().filter((terminal) => terminal.labels?.[CLAUDE_LABEL] || isCodex(terminal)).map((terminal) => terminal.address).join();
      if (open === this.lastOpen && Date.now() - this.indexed < INDEX_EVERY) return;
      this.lastOpen = open;
      cx.spawn((cx) => this.readIndex(cx));
    });
    cx.spawn((cx) => this.readIndex(cx));
  }

  ids() {
    return [...new Set(terminals().flatMap((terminal) => terminal.labels?.[CLAUDE_LABEL] ?? []))];
  }

  async read(cx) {
    const read = async (id) => {
      try {
        return [id, JSON.parse((await readTextFile(`${this.folder}/${id}.json`)) ?? 'null')];
      } catch {
        // Caught half written: the watch reports the rest of the write.
        return [id, this.records.get(id) ?? null];
      }
    };
    this.records = new Map(await Promise.all(this.ids().map(read)));
    cx.notify();
  }

  /** Which sessions could be resumed: read from Claude's and Codex's own files. */
  async readIndex(cx) {
    this.indexed = Date.now();
    try {
      const result = await exec('node', [`${appHome()}/mods/github/closed.mjs`], { timeout: 30_000 });
      if (result.code !== 0) throw new Error(result.stderr);
      const index = JSON.parse(result.stdout);
      this.closed = closedWork(index);
      // Codex doesn't say which session a terminal runs: it's taken to be the last one used in that folder.
      this.codexIn = new Map(index.filter((session) => session.tool === 'codex').sort((a, b) => a.at - b.at).map((session) => [session.cwd, session]));
      cx.notify();
    } catch (error) {
      console.log(`github: closed sessions not read: ${error.message}`);
    }
  }

  /** Opens a tab and types a command into its shell, so the person's own functions apply; returns its terminal. */
  async openTab(tab, command) {
    const call = async (command, args) => {
      const result = await exec(command, args, { timeout: 15_000 });
      if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim());
      return result.stdout;
    };
    const { terminal } = JSON.parse(await call('herdr-app', ['do', 'tab.new', JSON.stringify(tab)]));
    if (!terminal) throw new Error('Herdr opened no terminal');
    await call('hc', ['send', terminal, command, '--json']);
    return terminal;
  }

  /** Whether an open session was started to review any of these PRs, or is about to be. */
  isReviewing(prs) {
    return prs.some((pr) => this.starting.has(pr.key) || (this.open ?? []).some((session) => session.reviews?.[pr.key]));
  }

  /** Reviews these PRs together in a new session, in a tab behind the one shown. */
  review(prs, cx) {
    if (this.isReviewing(prs)) return;
    for (const pr of prs) this.starting.add(pr.key);
    this.error = null;
    cx.spawn(async (cx) => {
      const [{ key, number, author }] = prs;
      try {
        const name = `Review ${shortRef(parseReference(key))}${prs.length > 1 ? ` +${prs.length - 1}` : ''} ${author.name}`;
        const folder = reviewFolder(key.slice(0, key.lastIndexOf('/')), home());
        const terminal = await this.openTab({ name, folder, focus: false }, config.review.command.replaceAll('{urls}', prs.map((pr) => pr.url).join(' ')));
        const now = Date.now();
        const kept = Object.entries(this.reviews).filter(([, keys]) => Object.values(keys).some((at) => now - at < FORGET_REVIEWS));
        this.reviews = { ...Object.fromEntries(kept), [terminal]: Object.fromEntries(prs.map((pr) => [pr.key, now])) };
        localStorage.setItem(REVIEWS, JSON.stringify(this.reviews));
        cx.notify();
        // Its chip takes over once Claude has started.
        await cx.sleep(20_000);
      } catch (error) {
        this.error = `Could not start a review of #${number}: ${error.message}`;
      } finally {
        for (const pr of prs) this.starting.delete(pr.key);
        cx.notify();
      }
    });
    cx.notify();
  }

  /** Opens a tab in the session's folder and resumes it there. */
  resume(session, cx) {
    if (this.resuming.has(session.id)) return;
    this.resuming.add(session.id);
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const name = session.name.length > 40 ? `${session.name.slice(0, 39)}…` : session.name;
        await this.openTab({ name, folder: session.folder }, resumeCommand(session));
        // Until it has started and says which session it is, a second click would open it twice.
        await cx.sleep(20_000);
      } catch (error) {
        this.error = `Could not resume “${session.name}”: ${error.message}`;
      } finally {
        this.resuming.delete(session.id);
        cx.notify();
      }
    });
    cx.notify();
  }

  /** Reads the open sessions once per draw. */
  look() {
    const at = panes();
    const all = terminals();
    const branches = new Map(at.map((pane) => [pane.terminal, pane.branch]));
    const shown = sessions(spaces(), at, all);
    const parents = new Map(all.map((terminal) => [terminal.address, terminal.parent]));
    const owner = (address, depth = 0) => (!address || depth > 9 ? null : (shown.get(address) ?? owner(parents.get(address), depth + 1)));
    const live = new Set(all.map((terminal) => terminal.labels?.[CLAUDE_LABEL]).filter(Boolean));
    const codex = all.filter((terminal) => terminal.state === 'live' && isCodex(terminal)).map((terminal) => [terminal, this.codexIn.get(terminal.cwd)]);
    for (const [, session] of codex) if (session) live.add(session.id);
    this.live = live;
    const background = (terminal, more) => {
      const by = owner(terminal.parent);
      return {
        address: terminal.address,
        status: terminal.status === 'error' ? 'blocked' : terminal.status,
        name: terminal.name || terminal.title || terminal.address,
        where: by ? `${by.space.name} / ${by.name}` : 'Background',
        isBackground: true,
        ...more,
      };
    };
    this.open = [
      ...[...shown.values()]
        .filter((session) => session.status)
        .map((session) => ({ ...session, where: session.space.name, branch: branches.get(session.address) })),
      // An agent another one started runs without a pane until someone keeps it.
      ...all
        .filter((terminal) => terminal.state === 'live' && terminal.labels?.[CLAUDE_LABEL] && !shown.has(terminal.address))
        .map((terminal) => background(terminal, { claude: terminal.labels[CLAUDE_LABEL] })),
      ...codex
        .filter(([terminal, session]) => session && !shown.has(terminal.address))
        .map(([terminal, session]) => background(terminal, { branch: session.branch, repo: session.repo })),
    ].map((session) => ({ ...session, reviews: this.reviews[session.address] }));
  }

  on(prs) {
    return workOn(prs, this.open ?? [], this.records, this.closed, this.live ?? new Set());
  }

  /** A row of buttons, one per session, each jumping to it; null when no open session is involved. */
  chips(id, work) {
    if (!work.length) return null;
    const open = work.filter((one) => !one.session.isClosed);
    const isExpanded = this.expanded.has(id);
    const first = open.length ? open.slice(0, SHOWN) : work.slice(0, 1);
    const rest = work.filter((one) => !first.includes(one));
    const hidden = rest.every((one) => one.session.isClosed) ? `+${rest.length} closed` : `+${rest.length}`;
    return h_flex()
      .gap(5)
      .flex_wrap()
      .items_center()
      .children((isExpanded ? work : first).map((one) => this.chip(id, one)))
      .when(rest.length > 0, (el) =>
        el.child(
          div().id(`more-agents-${id}`).px(4).rounded(4).text_size(11).text_color(colors.muted).cursor_pointer().hover((style) => style.bg(colors.border))
            .tooltip(isExpanded ? 'Show fewer' : rest.slice(0, 8).map(sentence).join('\n'))
            .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (isExpanded) this.expanded.delete(id);
              else this.expanded.add(id);
              cx.notify();
            })
            .child(isExpanded ? 'less' : hidden),
        ),
      );
  }

  chip(id, one) {
    const { session } = one;
    const [color] = STATUS[session.status] ?? STATUS.idle;
    const isWorking = session.status === 'working';
    const isResuming = this.resuming.has(session.id);
    return h_flex()
      .id(`agent-${id}-${session.address}`)
      .flex_none()
      .max_w(210)
      .gap(5)
      .px(6)
      .py(1)
      .items_center()
      .rounded(4)
      .bg(`${color}1f`)
      .cursor_pointer()
      .hover((style) => style.bg(`${color}40`))
      .tooltip(`${sentence(one)} · click to ${session.isClosed ? 'resume it in a new tab' : session.isBackground ? 'peek at it' : 'jump there'}`)
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (session.isClosed) this.resume(session, cx);
        else run(session.isBackground ? 'terminal.peek' : 'agent.focus', { terminal: session.address });
      })
      .when(Boolean(session.isClosed), (el) =>
        el.child(svg('mods/github/icons/resume.svg').size(10).flex_none().text_color(colors.muted).when(isResuming, (el) => el.loop('opacity', { from: 0.3, to: 1, period: 700 }))),
      )
      .when(!session.isClosed, (el) =>
        el.child(div().size(6).rounded(3).flex_none().bg(color).when(isWorking, (el) => el.loop('opacity', { from: 0.3, to: 1, period: 1400 }))),
      )
      .child(div().min_w(0).truncate().text_size(11).text_color(color).child(isResuming ? `Resuming ${session.name}` : session.name));
  }
}

function sentence({ session, did, at, pr }) {
  const when = did === 'here' ? '' : ` ${age(new Date(at).toISOString())} ago`;
  const state = session.isClosed ? 'closed' : (STATUS[session.status] ?? STATUS.idle)[1];
  return `${session.where} / ${session.name} ${DID[did][1]} #${pr.number}${when} · ${state}`;
}
