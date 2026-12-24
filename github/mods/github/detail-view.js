// Draws one PR: what's going on first, then the evidence, each part foldable.
import { div, svg } from 'gpui-kit';
import { h_flex, v_flex, TextView } from 'gpui-base';
import { Approval, canApprove } from './approve.js';
import { splitAttachments } from './attachments.js';
import { colors, themed } from './colors.js';
import { chevron, ciDot, labelText } from './list-view.js';
import { Media } from './media.js';
import { Merge, mergePlan } from './merge.js';
import { age, isApproved, judgeMine, judgeReview, names, splitTitle } from './lists.js';

const CLIP = 600;
const LABELS = 3;
const people = () => [colors.cyan, colors.pink, colors.accent, colors.orange, colors.green, colors.yellow];
const CHECK = themed(() => ({
  failed: ['close', colors.red, 'failed'],
  cancelled: ['skip', colors.orange, 'cancelled'],
  running: ['clock', colors.yellow, 'running'],
  passed: ['check', colors.green, 'passed'],
  skipped: ['skip', colors.muted, 'skipped'],
}));
const VERDICT = themed(() => ({
  APPROVED: ['approved', colors.green],
  CHANGES_REQUESTED: ['requested changes', colors.red],
  DISMISSED: ['review dismissed', colors.muted],
  COMMENTED: ['reviewed', colors.cyan],
}));
const SEVERITY = themed(() => ({ blocker: colors.red, critical: colors.red, major: colors.orange, minor: colors.yellow, nit: colors.muted }));

const icon = (name, color, size = 13) => svg(`mods/github/icons/${name}.svg`).size(size).flex_none().text_color(color);
const text = (value, color = colors.foreground, size = 12) => div().text_size(size).text_color(color).child(value);
const pill = (value, color) =>
  div().flex_none().px(6).py(1).rounded(4).bg(`${color}26`).text_size(11).text_color(color).child(value);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function avatar(who, size = 18) {
  const choice = people();
  const color = choice[[...who.login].reduce((n, c) => n + c.charCodeAt(0), 0) % choice.length];
  return div()
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(size / 2)
    .bg(color)
    .text_size(size * 0.55)
    .font_semibold()
    .text_color(colors.background)
    .child(who.name[0].toUpperCase());
}

function duration(seconds) {
  if (seconds === null) return '';
  return seconds < 60 ? `${Math.round(seconds)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function stateOf(pr) {
  if (pr.state === 'MERGED') return ['Merged', colors.accent, 'merge'];
  if (pr.state === 'CLOSED') return ['Closed', colors.red, 'close'];
  if (pr.queued) return ['In merge queue', colors.orange, 'spinner'];
  if (pr.draft) return ['Draft', colors.muted, 'pr'];
  return ['Open', colors.green, 'pr'];
}

/** The status card's rows: `[icon, color, headline, detail, section it opens]`. */
export function statusRows(pr) {
  const of = (state) => pr.checks.filter((check) => check.state === state);
  const counts = Object.keys(CHECK).map((state) => [of(state).length, CHECK[state][2]]).filter(([n]) => n);
  const failed = of('failed');
  const checks = failed.length
    ? ['close', colors.red, `${plural(failed.length, 'check')} failed`, failed.map((c) => c.name).slice(0, 3).join(', ')]
    : of('running').length || pr.ci === 'running'
      ? ['clock', colors.yellow, 'Checks running', counts.map(([n, word]) => `${n} ${word}`).join(' · ')]
      : of('cancelled').length
        ? ['skip', colors.orange, `${plural(of('cancelled').length, 'check')} cancelled`, counts.map(([n, word]) => `${n} ${word}`).join(' · ')]
        : pr.checks.length
          ? ['check', colors.green, 'Checks passed', counts.map(([n, word]) => `${n} ${word}`).join(' · ')]
          : ['skip', colors.muted, 'No checks', ''];

  const by = (state) => pr.reviews.filter((r) => r.state === state && r.by.login !== pr.author.login);
  const changes = by('CHANGES_REQUESTED');
  const waiting = pr.requests.length ? `waiting on ${names(pr.requests)}` : '';
  const review = changes.length
    ? ['close', colors.red, `Changes requested by ${names(changes.map((r) => r.by))}`, changes.some((r) => r.onHead) ? '' : 'new commits since']
    : isApproved(pr)
      ? ['check', colors.green, `Approved by ${names(by('APPROVED').map((r) => r.by)) || 'a reviewer'}`, waiting]
      : by('COMMENTED').length
        ? ['review', colors.yellow, `Reviewed by ${names(by('COMMENTED').map((r) => r.by))}, not approved`, waiting]
        : pr.requests.length
          ? ['review', colors.yellow, 'Not reviewed yet', waiting]
          : ['review', colors.orange, 'No reviewer', 'nobody is asked to review this'];

  const toAnswer = pr.threads.filter((t) => t.last.login !== pr.me);
  const resolved = pr.allThreads.length - pr.threads.length;
  const comments = pr.threads.length
    ? ['comment', toAnswer.length ? colors.orange : colors.yellow, plural(pr.threads.length, 'open thread'), [toAnswer.length ? `${toAnswer.length} to answer` : 'your reply is last on all', resolved ? `${resolved} resolved` : ''].filter(Boolean).join(' · ')]
    : ['comment', colors.muted, resolved ? 'All threads resolved' : 'No review threads', resolved ? String(resolved) : ''];

  const blockers = [
    failed.some((c) => c.required) && 'a required check failed',
    pr.decision === 'REVIEW_REQUIRED' && 'needs an approval',
    pr.decision === 'CHANGES_REQUESTED' && 'changes requested',
  ].filter(Boolean);
  const merge =
    pr.conflict || pr.merge === 'DIRTY'
      ? ['merge', colors.red, `Conflicts with ${pr.base}`, 'merge or rebase to fix']
      : ({
          CLEAN: ['merge', colors.green, 'Can merge', `into ${pr.base}`],
          HAS_HOOKS: ['merge', colors.green, 'Can merge', `into ${pr.base}`],
          UNSTABLE: ['merge', colors.yellow, 'Can merge', 'though not every check passed'],
          BEHIND: ['merge', colors.orange, `Behind ${pr.base}`, 'update the branch first'],
          BLOCKED: ['merge', colors.orange, 'Merge blocked', blockers.join(', ') || 'by branch rules'],
          DRAFT: ['merge', colors.muted, 'Draft', 'mark it ready to merge'],
        }[pr.merge] ?? ['merge', colors.muted, 'GitHub is working out if this merges', '']);

  return [
    [...checks, 'checks'],
    [...review, 'comments'],
    [...comments, 'comments'],
    ...(pr.state === 'OPEN' ? [[...merge, null]] : []),
  ];
}

export class DetailView {
  /** `actions`: browse(url, cx), openRef(url, cx) → whether it was a PR, openPr(key, cx), copy(cx), notify. */
  constructor(actions) {
    this.actions = actions;
    this.approval = new Approval(actions.onChanged);
    this.merging = new Merge(actions.onChanged);
    this.media = new Media(actions.browse);
    this.reset();
  }

  /** Folds and expanded comments belong to the PR shown. */
  reset() {
    this.folds = {};
    this.expanded = new Set();
    this.approval.close();
    this.merging.close();
  }

  loadMedia(ref, pr, cx) {
    this.media.load(ref, [pr, ...pr.talk, ...pr.allThreads.flatMap((thread) => thread.comments)].map((one) => one.body), cx);
  }

  render(pr, stack, agents) {
    return v_flex()
      .gap(10)
      .child(this.header(pr))
      .when(Boolean(agents), (el) => el.child(agents))
      .child(this.status(pr, mergePlan(pr, stack.prs)))
      .when(Boolean(this.merging.plan) && pr.state === 'OPEN' && !pr.queued, (el) => el.child(this.merging.box(pr)))
      .when(Boolean(this.approval.head), (el) => el.child(this.approval.box(pr)))
      .when(stack.prs.length > 0, (el) => el.child(this.stack(pr, stack)))
      .child(this.checks(pr))
      .child(this.comments(pr))
      .child(this.description(pr))
      .child(this.files(pr));
  }

  header(pr) {
    const [state, color, stateIcon] = stateOf(pr);
    const { text: title, tickets } = splitTitle(pr);
    const kind = /\b([a-z]+(?:\([^)]*\))?!?):\s/i.exec(pr.title)?.[1];
    const [, repo] = pr.key.split('/');
    const button = (id, name, tip, run) =>
      div().id(id).p(5).rounded(5).cursor_pointer().tooltip(tip).hover((s) => s.bg(colors.border)).on_click(run).child(icon(name, colors.muted, 14));
    return v_flex()
      .gap(7)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            h_flex().flex_none().gap(5).px(9).py(3).items_center().rounded(11).bg(color)
              .child(icon(stateIcon, colors.background, 12).when(pr.queued && pr.state === 'OPEN', (el) => el.spin(1200)))
              .child(div().text_size(12).font_semibold().text_color(colors.background).child(state)),
          )
          .child(text(`${repo}#${pr.number}`, colors.accent, 12.5))
          .child(div().flex_1())
          .child(button('copy', 'copy', 'Copy URL', (_e, cx) => this.actions.copy(pr.url, cx)))
          .child(button('browser', 'open', 'Open on GitHub', (_e, cx) => this.actions.browse(pr.url, cx))),
      )
      .child(div().text_size(17).font_semibold().child(title))
      .child(
        h_flex().gap(6).items_center().flex_wrap()
          .child(avatar(pr.author))
          .child(text(pr.author.name))
          .child(text(`updated ${age(pr.updatedAt)} ago`, colors.muted, 11.5))
          .child(text(`+${pr.additions}`, colors.green))
          .child(text(`−${pr.deletions}`, colors.red))
          .child(text(plural(pr.changedFiles, 'file'), colors.muted, 11.5)),
      )
      .child(
        h_flex().gap(6).items_center().flex_wrap()
          .child(pill(pr.branch, colors.cyan))
          .child(text('→', colors.muted))
          .child(pill(pr.base, colors.cyan))
          .children(tickets.map((ticket) => pill(ticket, colors.pink)))
          .when(Boolean(kind), (el) => el.child(pill(kind, colors.accent)))
          .children(pr.labels.slice(0, LABELS).map((label) => this.label(label)))
          .when(pr.labels.length > LABELS, (el) =>
            el.child(
              div().id('more-labels').text_size(11).text_color(colors.muted)
                .tooltip(pr.labels.slice(LABELS).map((label) => label.name).join(', '))
                .child(`+${pr.labels.length - LABELS} labels`),
            ),
          ),
      );
  }

  /** GitHub's label colours are made for white pages: as text they vanish here, so they get a dot. */
  label(label) {
    return h_flex().flex_none().gap(5).px(6).py(1).items_center().rounded(4).bg(colors.raised)
      .child(div().size(7).rounded(4).bg(`#${label.color}`))
      .child(text(label.name, colors.muted, 11));
  }

  /** `plan`: what merging it would land, if it can. */
  status(pr, plan) {
    const isMine = pr.author.login === pr.me;
    const verdict = isMine ? judgeMine(pr, pr.me) : judgeReview(pr, pr.me);
    const [headline, color] =
      pr.state !== 'OPEN' || pr.queued
        ? stateOf(pr)
        : ({
            needs: ['Needs you', colors.orange],
            ready: ['Ready to merge', colors.green],
            todo: ['Your review is requested', colors.orange],
            new: ['New since your review', colors.accent],
          }[verdict.state] ?? [pr.draft ? 'Draft' : isMine ? 'Waiting on review' : 'Nothing for you to do', colors.yellow]);
    const isReady = Boolean(plan?.prs);
    const isQueued = pr.state === 'OPEN' && pr.queued;
    // Someone else's PR keeps labels in the bar, which a solid colour would drown.
    const isSolid = isReady || (isQueued && isMine);
    const title = isReady && plan.prs.length > 1 && !plan.above.length ? 'Stack ready to merge' : headline;
    const counts = ['failed', 'cancelled', 'running', 'passed'].map((state) => [state, pr.checks.filter((c) => c.state === state).length]).filter(([, n]) => n);
    const total = counts.reduce((n, [, count]) => n + count, 0);
    return v_flex()
      .rounded(8)
      .border(1)
      .border_color(isSolid ? color : `${color}99`)
      .bg(`${color}0f`)
      .overflow_hidden()
      .child(
        h_flex().px(12).py(8).gap(8).items_center().flex_wrap().bg(isSolid ? color : `${color}1f`)
          .when(isReady, (el) => el.child(icon('check', colors.background, 15)))
          .when(isQueued, (el) => el.child(icon('spinner', isSolid ? colors.background : color, 14).spin(1200)))
          .child(div().text_size(13).font_semibold().text_color(isSolid ? colors.background : color).child(title))
          // On my own PR the rows below already say all of this.
          .when(pr.state === 'OPEN' && !isMine, (el) => el.children(verdict.labels.filter((label) => label.tone !== 'queue').map((label) => labelText(label).text_size(11.5))))
          .when(canApprove(pr) && !this.approval.head, (el) => el.child(div().flex_1()).child(this.approval.button(pr)))
          .when(Boolean(plan?.after), (el) => el.child(text(`after #${plan?.after?.number}`, colors.orange, 11.5)))
          .when(Boolean(plan?.prs) && !this.merging.plan, (el) => el.child(div().flex_1()).child(div().rounded(6).bg(colors.background).child(this.merging.button(pr, plan)))),
      )
      .when(total > 0, (el) =>
        el.child(h_flex().h(4).w_full().children(counts.map(([state, n]) => div().h(4).w(`${(n / total) * 100}%`).bg(CHECK[state][1])))),
      )
      .children(
        statusRows(pr).map(([name, tint, title, detail, section], index) =>
          h_flex().id(`status-${index}`).px(12).py(6).gap(9).items_center()
            .when(Boolean(section), (el) =>
              el.cursor_pointer().hover((s) => s.bg(colors.raised)).on_click((_e, cx) => this.toggle(pr, section, cx)),
            )
            .child(icon(name, tint, 14))
            .child(div().flex_none().text_size(12.5).font_semibold().child(title))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(colors.muted).child(detail)),
        ),
      );
  }

  isOpen(pr, id) {
    const standard = {
      stack: true,
      checks: pr.checks.some((check) => ['failed', 'cancelled', 'running'].includes(check.state)),
      quiet: false,
      comments: pr.threads.length > 0,
      resolved: false,
      talk: false,
      description: true,
      files: false,
    };
    return this.folds[id] ?? standard[id];
  }

  toggle(pr, id, cx) {
    this.folds[id] = !this.isOpen(pr, id);
    cx.notify();
  }

  /** `jump`, `{ to, run }`: what a click on the header does instead of folding, which its arrow then does. */
  section(pr, id, name, title, color, summary, body, jump) {
    const open = this.isOpen(pr, id);
    return v_flex()
      .rounded(8)
      .border(1)
      .border_color(colors.border)
      .overflow_hidden()
      .child(
        h_flex().id(`section-${id}`).px(10).py(7).gap(7).items_center().bg(colors.raised).cursor_pointer()
          .hover((s) => s.bg(colors.border))
          .on_click((_e, cx) => (jump ? jump.run(cx) : this.toggle(pr, id, cx)))
          .child(
            div().id(`fold-${id}`).p(3).m(-3).rounded(4)
              .when(Boolean(jump), (el) =>
                el.hover((s) => s.bg(colors.background)).on_mouse_down('left', (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.toggle(pr, id, cx);
                }),
              )
              .child(chevron(!open)),
          )
          .child(icon(name, color))
          .child(div().text_size(12.5).font_semibold().child(title))
          .child(div().flex_1())
          .children(summary.filter(([value]) => value).map(([value, tint]) => text(value, tint, 11.5)))
          .when(Boolean(jump), (el) => el.child(pill(jump?.to, colors.accent))),
      )
      .when(open, (el) => el.child(body()));
  }

  /** A fold inside a section, for what rarely matters. */
  more(pr, id, title, body) {
    const open = this.isOpen(pr, id);
    return v_flex()
      .child(
        h_flex().id(`more-${id}`).px(12).py(6).gap(6).items_center().cursor_pointer().hover((s) => s.bg(colors.raised))
          .on_click((_e, cx) => this.toggle(pr, id, cx))
          .child(chevron(!open))
          .child(text(title, colors.muted, 11.5)),
      )
      .when(open, (el) => el.child(body()));
  }

  stack(pr, { prs, listed }) {
    const jump = listed && { to: `Show in ${listed.tab === 'me' ? 'Me' : 'Reviews'}`, run: (cx) => this.actions.reveal(listed, cx) };
    const at = prs.findIndex((other) => other.key === pr.key);
    return this.section(pr, 'stack', 'stack', 'Stack', colors.accent, [[`${at + 1} of ${prs.length}`, colors.accent]], () =>
      v_flex().py(4).children(
        prs.map((other) => {
          const current = other.key === pr.key;
          return h_flex().id(`stack-pr-${other.key}`).px(12).py(4).gap(8).items_center()
            .bg(current ? `${colors.accent}26` : colors.background)
            .when(!current, (el) => el.cursor_pointer().hover((s) => s.bg(colors.raised)).on_click((_e, cx) => this.actions.openPr(other.key, cx)))
            .child(other.state === 'MERGED' ? icon('merge', colors.accent, 10) : ciDot(`stack-pr-ci-${other.key}`, other, 8))
            .child(div().flex_none().text_size(11.5).text_color(current ? colors.accent : colors.muted).child(`#${other.number}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(splitTitle(other).text))
            .when(isApproved(other), (el) => el.child(icon('check', colors.green, 12)));
        }),
      ),
      jump,
    );
  }

  checks(pr) {
    const loud = pr.checks.filter((c) => ['failed', 'cancelled', 'running'].includes(c.state));
    const quiet = pr.checks.filter((c) => !loud.includes(c));
    const count = (state) => pr.checks.filter((c) => c.state === state).length;
    const summary = Object.entries(CHECK).map(([state, [, color, word]]) => [count(state) ? `${count(state)} ${word}` : '', color]);
    const row = (check, index) => {
      const [name, color] = CHECK[check.state];
      return h_flex().id(`check-${check.state}-${index}`).px(12).py(4).gap(8).items_center()
        .when(Boolean(check.url), (el) =>
          el.cursor_pointer().hover((s) => s.bg(colors.raised)).tooltip('Open the run').on_click((_e, cx) => this.actions.browse(check.url, cx)),
        )
        .child(icon(name, color))
        .child(
          h_flex().flex_1().min_w(0).gap(6).items_center()
            .child(div().min_w(0).truncate().text_size(12).child(check.name))
            .when(check.required, (el) => el.child(pill('required', check.state === 'failed' ? colors.red : colors.muted))),
        )
        .child(text(check.workflow, colors.muted, 11))
        .child(text(duration(check.seconds), colors.muted, 11));
    };
    return this.section(pr, 'checks', 'check', 'Checks', colors.cyan, pr.checks.length ? summary : [['none', colors.muted]], () =>
      v_flex().py(4)
        .children(loud.map(row))
        .when(quiet.length > 0, (el) =>
          el.child(this.more(pr, 'quiet', `${count('passed')} passed, ${count('skipped')} skipped`, () => v_flex().children(quiet.map(row)))),
        )
        .when(pr.moreChecks > 0, (el) => el.child(div().px(12).child(text(`${pr.moreChecks} more on GitHub`, colors.muted, 11.5)))),
    );
  }

  comments(pr) {
    const waits = (thread) => thread.last.login !== pr.me;
    const open = [...pr.threads].sort((a, b) => Number(waits(b)) - Number(waits(a)));
    const resolved = pr.allThreads.filter((thread) => thread.resolved);
    const toAnswer = open.filter(waits).length;
    const people = pr.talk.filter((item) => !item.bot);
    const bots = pr.talk.filter((item) => item.bot);
    const summary = [
      [toAnswer ? `${toAnswer} to answer` : '', colors.orange],
      [open.length - toAnswer ? `${open.length - toAnswer} answered` : '', colors.yellow],
      [resolved.length ? `${resolved.length} resolved` : '', colors.green],
      [people.length ? plural(people.length, 'comment') : '', colors.muted],
    ];
    const nothing = !open.length && !resolved.length && !pr.talk.length;
    return this.section(pr, 'comments', 'comment', 'Comments', colors.pink, nothing ? [['none', colors.muted]] : summary, () =>
      v_flex().p(8).gap(8)
        .when(nothing, (el) => el.child(text('No reviews or comments.', colors.muted)))
        .children(open.map((thread) => this.thread(pr, thread, waits(thread))))
        .children(people.map((item) => v_flex().p(9).rounded(6).bg(colors.raised).child(this.comment(item))))
        .when(bots.length > 0, (el) =>
          el.child(this.more(pr, 'talk', plural(bots.length, 'bot comment'), () => v_flex().px(9).gap(8).children(bots.map((item) => this.comment(item))))),
        )
        .when(resolved.length > 0, (el) =>
          el.child(this.more(pr, 'resolved', plural(resolved.length, 'resolved thread'), () => v_flex().gap(8).children(resolved.map((thread) => this.thread(pr, thread, false))))),
        ),
    );
  }

  thread(pr, thread, waits) {
    const [label, color] = thread.resolved ? ['resolved', colors.green] : waits ? [pr.author.login === pr.me ? 'to answer' : 'reply', colors.orange] : ['answered', colors.yellow];
    const slash = thread.path.lastIndexOf('/') + 1;
    return v_flex()
      .rounded(6)
      .bg(colors.raised)
      .border_l(3)
      .border_color(color)
      .px(9)
      .py(7)
      .gap(7)
      .child(
        h_flex().gap(6).items_center()
          .child(icon('file', colors.cyan, 12))
          .child(
            div().id(`path-${thread.id}`).flex_1().min_w(0).truncate().text_size(11.5).text_color(colors.cyan).tooltip(thread.path)
              .child(`${thread.path.slice(slash)}${thread.line ? `:${thread.line}` : ''}`),
          )
          .when(thread.outdated, (el) => el.child(pill('outdated', colors.muted)))
          .child(pill(label, color)),
      )
      .children(thread.comments.map((item) => this.comment(item)));
  }

  comment(item) {
    const [verdict, color] = VERDICT[item.verdict] ?? ['', colors.muted];
    // Our reviewers open a finding with "**[major] [spec]**" or "**[spec/major]**".
    const tag = /^\*\*((?:\[[^\]]+\]\s*)+)\*\*\s*/.exec(item.body);
    const tags = tag ? [...tag[1].matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]) : [];
    return v_flex()
      .gap(5)
      .child(
        h_flex().gap(6).items_center().flex_wrap()
          .child(avatar(item.by, 16))
          .child(div().text_size(12).font_semibold().child(item.by.name))
          .when(Boolean(verdict), (el) => el.child(pill(verdict, color)))
          .children(tags.map((name) => pill(name, SEVERITY[name.toLowerCase().split('/').find((part) => SEVERITY[part])] ?? colors.accent)))
          .child(
            div().id(`open-${item.id}`).text_size(11).text_color(colors.muted).cursor_pointer().tooltip('Open on GitHub')
              .hover((s) => s.text_color(colors.foreground))
              .on_click((_e, cx) => this.actions.browse(item.url, cx))
              .child(`${age(item.at)} ago`),
          ),
      )
      .children(this.markdown(item.id, tag ? item.body.slice(tag[0].length) : item.body, CLIP));
  }

  /** Markdown cut to `clip` characters behind a "Show more", all its attachments drawn; nothing for an empty text. */
  markdown(id, source, clip) {
    const body = source.replace(/<!--[\s\S]*?-->/g, '').trim();
    if (!body) return [];
    const long = body.length > clip * 1.3;
    const open = this.expanded.has(id);
    let shown = body;
    if (long && !open) {
      const cut = body.lastIndexOf('\n', clip);
      shown = body.slice(0, cut > clip / 2 ? cut : clip);
      // A cut inside a code block would leave the fence open.
      if ((shown.match(/^\s*```/gm) ?? []).length % 2) shown += '\n```';
      shown += '\n\n…';
    }
    const split = (source) => splitAttachments(source, (one) => this.media.shows(one));
    const parts = split(shown);
    if (shown !== body) parts.push(...split(body).filter((part) => part.id && !parts.some((one) => one.id === part.id)));
    const elements = parts.map((part, index) =>
      part.id
        ? this.media.render(`${id}-${index}`, part)
        : TextView.markdown(index ? `md-${id}-${index}` : `md-${id}`, part)
            .selectable(true)
            .text_size(12.5)
            .on_link_click((url, cx) => this.actions.openRef(url, cx) || this.actions.browse(url, cx)),
    );
    if (!long) return elements;
    return [
      ...elements,
      div().id(`expand-${id}`).text_size(11.5).text_color(colors.accent).cursor_pointer()
        .on_click((_e, cx) => {
          if (open) this.expanded.delete(id);
          else this.expanded.add(id);
          cx.notify();
        })
        .child(open ? 'Show less' : 'Show more'),
    ];
  }

  description(pr) {
    return this.section(pr, 'description', 'text', 'Description', colors.yellow, [], () => {
      const body = this.markdown(`body-${pr.key}`, pr.body, 1500);
      return v_flex().p(12).gap(8).children(body.length ? body : [text('No description.', colors.muted)]);
    });
  }

  files(pr) {
    const summary = [[plural(pr.changedFiles, 'file'), colors.muted], [`+${pr.additions}`, colors.green], [`−${pr.deletions}`, colors.red]];
    return this.section(pr, 'files', 'file', 'Files', colors.green, summary, () =>
      v_flex().py(4)
        .children(
          [...pr.files].sort((a, b) => b.additions + b.deletions - a.additions - a.deletions).map((file) => {
            const slash = file.path.lastIndexOf('/') + 1;
            return h_flex().id(`file-${file.path}`).px(12).py(3).gap(8).items_center().tooltip(file.path)
              .child(div().flex_none().max_w('60%').truncate().text_size(12).child(file.path.slice(slash)))
              .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(colors.muted).child(file.path.slice(0, slash)))
              .child(text(`+${file.additions}`, colors.green, 11))
              .child(text(`−${file.deletions}`, colors.red, 11));
          }),
        )
        .when(pr.changedFiles > pr.files.length, (el) =>
          el.child(div().px(12).py(4).child(text(`${pr.changedFiles - pr.files.length} more on GitHub`, colors.muted, 11.5))),
        ),
    );
  }
}
