// The Merge queue tab: every PR in the configured merge queue, whoever opened it, in the order they will merge.
import { div, svg } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { exec } from 'herdr';
import { CONTEXT, checksOf, progressOf, verdictOf } from './checks.js';
import { colors, TONES } from './colors.js';
import { PERSON, age, beginRead, graphql, person, splitTitle } from './lists.js';
import { queueTint, ciDot, progressBar, solidPill } from './list-view.js';
import { queueRepo } from './config.js';
import { load, save } from './store.js';

const REFRESH_SHOWN = 20_000;
const REFRESH_BEHIND = 60_000;
// The checks that count are the queue's own, on the PR merged with everything ahead of it.
const QUERY = `query($owner: String!, $repo: String!, $branch: String!) { viewer { login }
  repository(owner: $owner, name: $repo) { mergeQueue(branch: $branch) { entries(first: 50) { totalCount nodes {
    position state enqueuedAt estimatedTimeToMerge enqueuer { ${PERSON} }
    headCommit { statusCheckRollup { state contexts(first: 100) { nodes { ${CONTEXT} } } latest: contexts(last: 100) { nodes { ${CONTEXT} } } } }
    pullRequest { number title url headRefName baseRefName stack { number } author { ${PERSON} } } } } } } }`;

const pageOf = ({ owner, repo, branch }) => `https://github.com/${owner}/${repo}/queue/${branch}`;
const spinner = () => svg('mods/github/icons/spinner.svg').spin(1200);
const icon = (name) => svg(`mods/github/icons/${name}.svg`);
const STATE = {
  QUEUED: () => solidPill('Waiting its turn', TONES.queue, icon('clock')),
  AWAITING_CHECKS: () => solidPill('Testing', TONES.queue, spinner()),
  MERGEABLE: () => solidPill('Checks passed', colors.green, icon('check')),
  LOCKED: () => solidPill('Merging', colors.green, spinner()),
  UNMERGEABLE: () => solidPill("Can't merge", colors.red, icon('close')),
};

export async function fetchQueue() {
  const at = queueRepo();
  const data = await graphql(exec, QUERY, Object.entries(at).map(([name, value]) => `${name}=${value}`));
  const entries = data.repository.mergeQueue?.entries ?? { totalCount: 0, nodes: [] };
  return {
    me: data.viewer.login,
    total: entries.totalCount,
    prs: entries.nodes
      .filter((entry) => entry.pullRequest)
      .sort((a, b) => a.position - b.position)
      .map(({ pullRequest: pr, headCommit, ...entry }) => {
        const rollup = headCommit?.statusCheckRollup;
        const checks = rollup ? checksOf([...rollup.contexts.nodes, ...rollup.latest.nodes]) : [];
        return {
          key: `${at.owner}/${at.repo}/${pr.number}`,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          branch: pr.headRefName,
          base: pr.baseRefName,
          stack: pr.stack?.number ?? null,
          author: person(pr.author),
          position: entry.position,
          state: entry.state,
          queuedAt: entry.enqueuedAt,
          queuedBy: person(entry.enqueuer),
          secondsLeft: entry.estimatedTimeToMerge,
          ci: verdictOf(checks, rollup?.state),
          jobs: progressOf(checks),
        };
      }),
  };
}

export class QueueTab {
  /** `lists` lends its buttons and session chips. `onLeft(key, cx)`: a PR is no longer queued, merged or not. */
  constructor(lists, { onOpen, onBrowse, onLeft }) {
    this.lists = lists;
    this.onOpen = onOpen;
    this.onBrowse = onBrowse;
    this.onLeft = onLeft;
    this.data = load('queue', null);
    this.tried = 0;
    this.pending = false;
    this.error = null;
  }

  get count() {
    return queueRepo() ? (this.data?.total ?? 0) : 0;
  }

  refreshIfDue(isShown, cx) {
    if (Date.now() - this.tried >= (isShown ? REFRESH_SHOWN : REFRESH_BEHIND)) this.refresh(cx);
  }

  refresh(cx) {
    if (this.pending || !queueRepo()) return;
    this.pending = true;
    this.tried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const before = this.data?.prs ?? [];
        const at = beginRead();
        this.data = { ...(await fetchQueue()), at: Date.now() };
        this.error = null;
        save('queue', this.data);
        const queued = new Set(this.data.prs.map((pr) => pr.key));
        for (const key of queued) this.lists.store.patch({ key, queued: true }, at);
        this.lists.store.save();
        for (const { key } of before) if (!queued.has(key)) this.onLeft(key, cx);
      } catch (error) {
        this.error = error.message;
      } finally {
        this.pending = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  buttons() {
    const button = (id, text, tooltip, onClick) =>
      div().id(id).px(8).py(5).rounded(5).text_size(11).text_color(colors.muted).cursor_pointer().hover((style) => style.bg(colors.border))
        .tooltip(tooltip).on_click(onClick).child(text);
    const at = this.data?.at;
    return h_flex()
      .child(button('queue-page', 'GitHub', "Open the queue's page on GitHub", (_e, cx) => this.onBrowse(pageOf(queueRepo()), cx)))
      .child(button('refresh', this.pending ? 'Loading…' : 'Refresh', at ? `Updated ${new Date(at).toLocaleTimeString()} · click to refresh` : 'Refresh', (_e, cx) => this.refresh(cx)));
  }

  render() {
    const note = (text, color = colors.muted) => div().px(12).py(10).text_size(12).text_color(color).child(text);
    const { data, error } = this;
    return v_flex()
      .id('list-queue')
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .pt(6)
      .pb(12)
      .when(Boolean(error), (el) => el.child(note(error, colors.red)))
      .when(!data && !error, (el) => el.child(note('Loading the merge queue…')))
      .when(data?.prs.length === 0, (el) => el.child(note(`Nothing is in the merge queue for ${queueRepo().repo}.`)))
      .children((data?.prs ?? []).map((pr) => this.card(pr)))
      .when(data?.total > data?.prs.length, (el) => el.child(note(`${data.total - data.prs.length} more in the queue.`)));
  }

  card(pr) {
    const { me } = this.data;
    const isStuck = pr.state === 'UNMERGEABLE';
    const color = isStuck ? colors.red : TONES.queue;
    const { text, tickets } = splitTitle(pr);
    const work = this.lists.agents.on([pr]).filter((one) => !one.session.isClosed);
    const who = (one) => (one.login === me ? 'you' : one.name);
    const about = [`#${pr.number}`, who(pr.author), ...tickets.slice(0, 1)].join(' · ');
    const queued = `queued ${pr.queuedBy.login === pr.author.login ? '' : `by ${who(pr.queuedBy)} `}${age(pr.queuedAt)} ago`;
    return h_flex()
      .id(`queue-${pr.key}`)
      .flex_none()
      .mx(8)
      .my(3)
      .px(8)
      .py(6)
      .gap(8)
      .items_start()
      .rounded(6)
      .border(1)
      .border_color(color)
      .bg(isStuck ? `${colors.red}1f` : queueTint())
      .cursor_pointer()
      .hover((style) => style.bg(colors.raised))
      .tooltip(`${pr.title} · ${pr.branch} → ${pr.base} · Cmd-click opens GitHub`)
      .on_click((event, cx) => {
        if (event.modifiers?.platform || event.modifiers?.control) this.onBrowse(pr.url, cx);
        else this.onOpen(pr, cx);
      })
      .child(div().flex_none().min_w(14).text_size(12.5).font_semibold().text_color(color).child(String(pr.position)))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(text))
              .children(STATE[pr.state] ? [STATE[pr.state]()] : [])
              .child(this.lists.copyButton(`queue-${pr.key}`, pr.url, 'PR')),
          )
          .child(
            h_flex()
              .gap(8)
              .flex_wrap()
              .items_center()
              .text_size(11)
              .text_color(colors.muted)
              .child(ciDot(`queue-ci-${pr.key}`, pr, 7))
              .child(div().child(about))
              .when(pr.jobs.running.length > 0, (el) => el.child(progressBar(`queue-progress-${pr.key}`, pr.jobs)))
              .when(pr.jobs.failed.length > 0, (el) => el.children(this.lists.failedJobs(pr)))
              .when(pr.secondsLeft > 0 && !isStuck, (el) => el.child(div().text_color(TONES.queue).child(`~${Math.ceil(pr.secondsLeft / 60)} min left`)))
              .child(div().child(queued)),
          )
          .when(work.length > 0, (el) => el.child(this.lists.agents.chips(`queue-${pr.key}`, work))),
      );
  }
}
