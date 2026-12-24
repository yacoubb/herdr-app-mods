// Draws the Me and Reviews tabs and keeps their lists fresh.
import { div, svg } from 'gpui-kit';
import { h_flex, v_flex, ScrollHandle } from 'gpui-base';
import { exec } from 'herdr';
import { colors, themed, TONES } from './colors.js';
import { config } from './config.js';
import { panelShown } from './place.js';
import { GROUPINGS, age, beginRead, byOpening, byPerson, fetchChecks, fetchList, fetchStack, isStarred, pinStarred, readyIn, sectionsOf, splitTitle, stacksOf, withStar } from './lists.js';
import { parseReference } from './refs.js';
import { Agents } from './agents.js';
import { Shared } from './shared.js';
import { searchSections, wordsOf } from './search.js';
import { TABS, load, save } from './store.js';

const REFRESH_EVERY = 120_000;
const PROGRESS_EVERY = 20_000;
const JOBS = 2;
const COPIED_FOR = 1500;
const PULSE_FOR = 2800;
const CI = themed(() => ({
  passed: [colors.green, 'CI passed'],
  failed: [colors.red, 'CI failed'],
  running: [colors.yellow, 'CI running'],
  none: [colors.border, 'No CI'],
}));
const SECTION_COLOR = themed(() => ({ starred: colors.yellow, needs: colors.orange, todo: colors.orange, new: colors.accent, ready: colors.green, waiting: colors.yellow, old: colors.border }));

/** How many groups want something from me, for the tab's badge. */
function pressing(tab, list) {
  if (!list) return 0;
  return sectionsOf(tab, list)
    .filter((section) => ['needs', 'todo', 'new'].includes(section.id))
    .reduce((n, section) => n + section.groups.length, 0);
}

export function tabBar(active, lists, queued, onSelect) {
  const tab = (id, name, count) =>
    h_flex()
      .id(`view-${id}`)
      .h(26)
      .px(9)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(12.5)
      .font_semibold()
      .text_color(id === active ? colors.foreground : colors.muted)
      .bg(id === active ? colors.border : colors.background)
      .hover((style) => style.bg(colors.border))
      .on_click((_e, cx) => onSelect(id, cx))
      .child(name)
      .when(count > 0, (el) => el.child(div().text_size(11).text_color(colors.orange).child(String(count))));
  return h_flex()
    .gap(4)
    .child(tab('me', 'Me', pressing('me', lists.data.me)))
    .child(tab('reviews', 'Reviews', pressing('reviews', lists.data.reviews)))
    .when(Boolean(config.mergeQueue), (el) => el.child(tab('queue', 'Merge queue', queued)))
    .child(tab('pr', 'PR', 0));
}

export class ListTabs {
  constructor(store, onOpen, onBrowse) {
    this.store = store;
    this.onOpen = onOpen;
    this.onBrowse = onBrowse;
    this.folds = load('folds', {});
    this.words = [];
    // Folds clicked while searching, which start open and are forgotten with the search.
    this.searchFolds = {};
    // Kept here as well as in the shared file, so the first draw already has them.
    this.shared = new Shared(
      { stars: load('stars', []), grouping: load('grouping', {}) },
      {
        onPrefs: ({ stars, grouping }) => {
          save('stars', stars);
          save('grouping', grouping);
        },
        onList: (tab, list) => {
          if (list.at > (this.data[tab]?.at ?? 0)) this.store.putList(tab, list);
        },
      },
    );
    this.scroll = { me: ScrollHandle.new(), reviews: ScrollHandle.new() };
    this.busy = new Set();
    this.agents = new Agents();
    this.pulse = null;
    this.scrollTo = null;
    this.copied = null;
    this.hovered = null;
    this.tried = {};
    this.pending = {};
    this.errors = {};
  }

  get data() {
    return { me: this.store.list('me'), reviews: this.store.list('reviews') };
  }

  get stars() {
    return this.shared.prefs.stars;
  }

  get grouping() {
    return this.shared.prefs.grouping;
  }

  start(cx) {
    this.agents.start(cx);
    this.shared.start(cx);
    // Both lists refresh while the panel shows, so each tab's badge is right before it is opened.
    const tick = (cx) => {
      if (!panelShown()) return;
      for (const tab of TABS) this.refreshIfDue(tab, cx);
      this.followRuns(cx);
    };
    cx.timer.every(5000, tick);
    tick(cx);
  }

  refreshIfDue(tab, cx) {
    if (!(tab in this.data)) return;
    const last = Math.max(this.tried[tab] ?? 0, this.data[tab]?.at ?? 0);
    if (Date.now() - last >= REFRESH_EVERY) this.refresh(tab, cx);
  }

  refresh(tab, cx) {
    if (this.pending[tab]) return;
    this.pending[tab] = true;
    this.tried[tab] = Date.now();
    cx.spawn(async (cx) => {
      try {
        const started = beginRead();
        this.store.putList(tab, { ...(await fetchList(exec, tab, this.data[tab]?.prs)), started, at: Date.now() });
        this.errors[tab] = null;
      } catch (error) {
        this.errors[tab] = error.message;
      } finally {
        this.pending[tab] = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  /** Keeps the progress of running CI current between refreshes. */
  followRuns(cx) {
    if (this.following || Date.now() - (this.followed ?? 0) < PROGRESS_EVERY) return;
    const isRunning = (pr) => pr.ci === 'running' || pr.jobs?.running.length > 0;
    const running = [...new Set(TABS.flatMap((tab) => (this.data[tab]?.prs ?? []).filter(isRunning)))];
    if (!running.length) return;
    this.following = true;
    this.followed = Date.now();
    cx.spawn(async (cx) => {
      try {
        const at = beginRead();
        const found = await fetchChecks(exec, running.map((pr) => pr.id));
        for (const { id, key } of running) this.store.patch({ key, ...found.get(id) }, at);
        this.store.save();
      } catch {
        // The next full refresh reports what's wrong with GitHub.
      } finally {
        this.following = false;
        cx.notify();
      }
    });
  }

  /** The listed stack `key` belongs to, bottom first; empty when it stands alone or isn't listed. */
  stackOf(key) {
    for (const list of [this.data.me, this.data.reviews]) {
      const stack = list && stacksOf(list.prs).find((prs) => prs.some((pr) => pr.key === key));
      if (stack?.length > 1) return stack;
    }
    return [];
  }

  refreshStack(tab, key, prs, cx) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    cx.spawn(async (cx) => {
      try {
        const ref = parseReference((prs.find((pr) => pr.stack) ?? prs[0]).key);
        this.store.putStack(prs, await fetchStack(exec, ref, prs));
        this.errors[tab] = null;
      } catch (error) {
        this.errors[tab] = error.message;
      } finally {
        this.busy.delete(key);
        cx.notify();
      }
    });
    cx.notify();
  }

  /** Refreshes a PR wherever it's listed, with the stack it is in. */
  refreshPr(key, cx) {
    for (const tab of TABS) {
      const prs = this.data[tab] && stacksOf(this.data[tab].prs).find((stack) => stack.some((pr) => pr.key === key));
      if (prs) this.refreshStack(tab, prs[0].key, prs, cx);
    }
  }

  /** Where the stack numbered like `ref` is listed: `{ tab, key }`, or null. */
  findStack(ref) {
    for (const tab of TABS) {
      const has = (pr) => pr.stack === Number(ref.number) && pr.key.startsWith(`${ref.owner}/${ref.repo}/`);
      const stack = this.data[tab] && stacksOf(this.data[tab].prs).find((prs) => prs.some(has));
      if (stack) return { tab, key: stack[0].key };
    }
    return null;
  }

  /** Where the first of these PRs that is listed at all is listed: `{ tab, key }`, or null. */
  locate(keys) {
    const lists = TABS.filter((tab) => this.data[tab]).map((tab) => [tab, stacksOf(this.data[tab].prs)]);
    for (const key of keys) {
      for (const [tab, stacks] of lists) {
        const stack = stacks.find((prs) => prs.some((pr) => pr.key === key));
        if (stack) return { tab, key: stack[0].key };
      }
    }
    return null;
  }

  /** Unfolds a stack, brings it into view and pulses it for a moment. */
  reveal({ tab, key }, cx) {
    const section = this.sections(tab).find(({ groups }) => groups.some((group) => group.key === key));
    this.folds[`${tab}:${section.id}`] = false;
    this.folds[`${tab}:stack:${key}`] = false;
    save('folds', this.folds);
    const pulse = { key };
    this.pulse = pulse;
    this.scrollTo = key;
    cx.timer.after(PULSE_FOR, (cx) => {
      if (this.pulse !== pulse) return;
      this.pulse = null;
      cx.notify();
    });
    cx.notify();
  }

  /** Shows only what holds all of `query`'s words, in both tabs. */
  search(query, cx) {
    const words = wordsOf(query);
    if (words.join(' ') === this.words.join(' ')) return;
    this.words = words;
    this.searchFolds = {};
    for (const tab of TABS) this.scroll[tab].scroll_to_item(0);
    cx.notify();
  }

  /** The sections as shown: narrowed to the search. */
  found(tab) {
    if (!this.data[tab]) return [];
    const sessionsOn = (pr) => {
      const work = this.agents.on([pr]);
      const open = work.filter((one) => !one.session.isClosed);
      return (open.length ? open : work.slice(0, 1)).map((one) => one.session.name);
    };
    return searchSections(tab, this.sections(tab), this.words, sessionsOn);
  }

  countFound(tab) {
    return this.found(tab).flatMap((section) => section.groups).reduce((n, group) => n + group.found.length, 0);
  }

  isFolded(key, standard) {
    return this.words.length ? (this.searchFolds[key] ?? standard) : (this.folds[key] ?? standard);
  }

  isByDate(tab) {
    return this.grouping[tab] === 'date';
  }

  sections(tab) {
    const sections = sectionsOf(tab, this.data[tab]);
    const grouped = this.isByDate(tab) ? byOpening(sections) : this.grouping[tab] === 'person' ? byPerson(sections) : sections;
    return pinStarred(grouped, this.stars);
  }

  groupButton(tab) {
    const options = GROUPINGS[tab];
    const at = Math.max(0, options.findIndex(([id]) => id === this.grouping[tab]));
    const next = options[(at + 1) % options.length];
    return div()
      .id('grouping')
      .px(8)
      .py(5)
      .rounded(5)
      .text_size(11)
      .text_color(colors.accent)
      .cursor_pointer()
      .hover((style) => style.bg(colors.border))
      .tooltip(`${options[at][2]} · click for “${next[1]}”`)
      .on_click((_e, cx) => {
        this.shared.update((prefs) => ({ ...prefs, grouping: { ...prefs.grouping, [tab]: next[0] } }), cx);
      })
      .child(options[at][1]);
  }

  refreshButton(tab) {
    const at = this.data[tab]?.at;
    return div()
      .id('refresh')
      .px(8)
      .py(5)
      .rounded(5)
      .text_size(11)
      .text_color(colors.muted)
      .cursor_pointer()
      .hover((style) => style.bg(colors.border))
      .tooltip(at ? `Updated ${new Date(at).toLocaleTimeString()} · click to refresh` : 'Refresh')
      .on_click((_e, cx) => this.refresh(tab, cx))
      .child(this.pending[tab] ? 'Loading…' : 'Refresh');
  }

  toggle(key, folded, cx) {
    if (this.words.length) this.searchFolds[key] = !folded;
    else {
      this.folds[key] = !folded;
      save('folds', this.folds);
    }
    cx.notify();
  }

  render(tab) {
    const list = this.data[tab];
    const error = this.errors[tab];
    const note = (text, color = colors.muted) => div().px(12).py(10).text_size(12).text_color(color).child(text);
    const sections = this.found(tab);
    const none = this.words.length ? 'Nothing here matches.' : tab === 'me' ? 'No open PRs.' : 'No reviews waiting.';
    // Scrolling to a group counts the scroll area's direct children, so sections aren't wrapped.
    const items = [
      ...[error, this.agents.error].filter(Boolean).map((text) => ({ el: note(text, colors.red) })),
      ...(!list && !error ? [{ el: note('Loading your PRs…') }] : []),
      ...(list && !sections.length ? [{ el: note(none) }] : []),
      ...sections.flatMap((section) => this.section(tab, section)),
      ...(list?.missing ? [{ el: note(`${list.missing} older PRs not shown.`) }] : []),
    ];
    const target = this.scrollTo ? items.findIndex((item) => item.key === this.scrollTo) : -1;
    if (target >= 0) {
      this.scroll[tab].scroll_to_item(target);
      this.scrollTo = null;
    }
    return v_flex()
      .id(`list-${tab}`)
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll[tab])
      .pb(12)
      .children(items.map((item) => item.el));
  }

  group(tab, group) {
    return { key: group.key, el: group.prs.length > 1 ? this.stack(tab, group) : this.row(tab, group.prs[0]) };
  }

  section(tab, { id, name, groups }) {
    const key = `${tab}:${id}`;
    const folded = this.isFolded(key, id === 'old' && !this.words.length);
    const count = groups.reduce((n, group) => n + (group.found ?? group.prs).length, 0);
    const header = h_flex()
      .id(`section-${id}`)
      .flex_none()
      .h(32)
      .px(12)
      .gap(6)
      .items_center()
      .cursor_pointer()
      .hover((style) => style.bg(colors.raised))
      .on_click((_e, cx) => this.toggle(key, folded, cx))
      .child(chevron(folded))
      .child(div().size(7).rounded(4).flex_none().bg(SECTION_COLOR[id] ?? colors.cyan))
      .child(div().text_size(12).font_semibold().text_color(colors.muted).child(name))
      .child(div().text_size(11).text_color(colors.muted).child(String(count)));
    return [{ el: header }, ...(folded ? [] : groups.map((group) => this.group(tab, group)))];
  }

  /** `found`: the PRs a search is after; the header still speaks for the whole stack. */
  stack(tab, { key, prs, section, openedAt, found = prs }) {
    const foldKey = `${tab}:stack:${key}`;
    const isPart = found.length < prs.length;
    const folded = this.isFolded(foldKey, isPart ? false : (this.folds[foldKey] ?? section !== 'needs'));
    const count = (test) => prs.filter(test).length;
    const jobs = [...new Set(prs.flatMap((pr) => (pr.jobs?.failed ?? []).map((job) => job.name)))];
    const isQueued = prs.every((pr) => pr.queued);
    const runs = prs.map((pr) => pr.jobs).filter((checks) => checks?.running.length);
    const totals = [
      [count((pr) => pr.ci === 'failed'), folded && jobs.length ? `CI failed: ${some(jobs)}` : 'CI failed', colors.red],
      [count((pr) => pr.conflict), 'conflicts', colors.red],
      [prs.reduce((n, pr) => n + pr.toAnswer, 0), tab === 'me' ? 'to answer' : 'replies to you', colors.orange],
      [isQueued ? 0 : count((pr) => pr.queued), 'in merge queue', TONES.queue, true],
      [count((pr) => pr.approved), 'approved', colors.green],
      [count((pr) => !pr.approved), 'not approved', colors.muted],
    ].filter(([n]) => n > 0);
    const work = this.agents.on(prs);
    const ready = readyIn(prs);
    const isReady = ready === prs.length;
    return v_flex()
      .relative()
      .flex_none()
      .mx(8)
      .my(3)
      .rounded(6)
      .border(1)
      .border_color(isQueued ? TONES.queue : isReady ? colors.green : colors.border)
      .when(isReady, (el) => el.bg(readyTint()))
      .when(isQueued, (el) => el.bg(queueTint()))
      .child(
        v_flex()
          .id(`stack-${key}`)
          .px(8)
          .py(6)
          .gap(4)
          .rounded(5)
          .when(!folded, (el) => el.rounded_b(0).mb(3))
          .bg(HEADER_SHADE)
          .cursor_pointer()
          .hover((style) => style.bg(colors.raised))
          .on_click((_e, cx) => this.toggle(foldKey, folded, cx))
          .when(tab === 'reviews', (el) => el.on_hover((on, cx) => this.hover(`stack-${key}`, on, cx)))
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(chevron(folded))
              .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().child(splitTitle(prs[0]).text))
              .children(this.reviewButton(tab, `stack-${key}`, prs))
              .when(ready > 0, (el) => el.child(isReady ? readyPill('Stack ready to merge') : partPill(`${ready} of ${prs.length} ready`)))
              .when(isQueued, (el) => el.child(queuePill('Stack in merge queue')))
              .child(div().flex_none().text_size(11).text_color(colors.accent).child(isPart ? `${found.length} of ${prs.length} PRs` : `${prs.length} PRs`))
              .when(this.isByDate(tab), (el) => el.child(div().flex_none().text_size(10.5).text_color(colors.muted).child(age(openedAt))))
              .child(this.starButton(key, prs, 'stack'))
              .child(this.copyButton(`stack-${key}`, stackLink(prs), 'stack'))
              .child(this.refreshOne(tab, key, prs, 'stack')),
          )
          .child(
            h_flex()
              .pl(17)
              .gap(8)
              .items_center()
              .flex_wrap()
              .child(div().text_size(11).text_color(colors.cyan).child(prs[0].repo))
              .child(h_flex().gap(3).items_center().children(prs.map((pr) => ciDot(`stack-ci-${pr.key}`, pr, 6))))
              .when(folded && runs.length > 0, (el) =>
                el.child(
                  progressBar(`progress-${key}`, {
                    total: runs.reduce((n, run) => n + run.total, 0),
                    done: runs.reduce((n, run) => n + run.done, 0),
                    failed: runs.flatMap((run) => run.failed),
                    running: runs.flatMap((run) => run.running),
                  }),
                ),
              )
              .children(totals.map(([n, text, color, isQueue]) => (isQueue ? spinning : div)().text_size(11).text_color(color).child(`${n} ${text}`))),
          )
          .when(work.length > 0, (el) => el.child(div().pl(17).child(this.agents.chips(key, work)))),
      )
      .when(!folded, (el) => el.children(found.map((pr) => this.row(tab, pr, work, isReady, isQueued))))
      .when(this.pulse?.key === key, (el) => el.child(pulse()));
  }

  /** Refreshes one stack, or one PR that isn't in any. */
  refreshOne(tab, key, prs, what) {
    const busy = this.busy.has(key);
    return div()
      .id(`refresh-${key}`)
      .flex_none()
      .p(3)
      .rounded(4)
      .cursor_pointer()
      .hover((style) => style.bg(colors.border))
      .tooltip(`Refresh this ${what}`)
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.refreshStack(tab, key, prs, cx);
      })
      .child(
        svg('mods/github/icons/refresh.svg')
          .size(12)
          .text_color(busy ? colors.accent : colors.muted)
          .when(busy, (el) => el.spin(900)),
      );
  }

  hover(id, on, cx) {
    if (on) this.hovered = id;
    else if (this.hovered === id) this.hovered = null;
    cx.notify();
  }

  /** Starts a code review of the PRs that need mine; there while the pointer is on them, or one is starting. */
  reviewButton(tab, id, prs) {
    const due = prs.filter((pr) => ['todo', 'new'].includes(pr.state));
    if (tab !== 'reviews' || !due.length || !config.review) return [];
    const isStarting = due.some((pr) => this.agents.starting.has(pr.key));
    if (!isStarting && (this.hovered !== id || this.agents.isReviewing(due))) return [];
    return [
      h_flex()
        .id(`review-${id}`)
        .flex_none()
        .h(18)
        .px(7)
        .gap(4)
        .items_center()
        .rounded(9)
        .bg(`${colors.accent}33`)
        .text_size(10.5)
        .font_semibold()
        .text_color(colors.accent)
        .hover((style) => style.bg(`${colors.accent}66`))
        .tooltip(`Reviews ${due.map((pr) => `#${pr.number}`).join(', ')} in a new tab. ${config.review.hint ?? `Runs ${config.review.command}`}`)
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.agents.review(due, cx);
        })
        .child(svg(`mods/github/icons/${isStarting ? 'spinner' : 'review'}.svg`).size(10).flex_none().text_color(colors.accent).when(isStarting, (el) => el.spin(1200)))
        .child(isStarting ? 'Starting review…' : due.length > 1 ? `Start code review of ${due.length} PRs` : 'Start code review'),
    ];
  }

  /** Pins a stack, or a PR that isn't in any, to the top of its tab. */
  starButton(key, prs, what) {
    const starred = isStarred(prs, this.stars);
    return div()
      .id(`star-${key}`)
      .flex_none()
      .p(3)
      .rounded(4)
      .cursor_pointer()
      .hover((style) => style.bg(colors.border))
      .tooltip(starred ? `Unstar this ${what}` : `Star this ${what} to pin it to the top`)
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.shared.update((prefs) => ({ ...prefs, stars: withStar(prefs.stars, prs, !starred) }), cx);
      })
      .child(svg(`mods/github/icons/${starred ? 'star-filled' : 'star'}.svg`).size(12).text_color(starred ? colors.yellow : colors.muted));
  }

  /** Copies a link, and says so for a moment. */
  copyButton(id, link, what) {
    const isCopied = this.copied?.id === id;
    return div()
      .id(`copy-${id}`)
      .flex_none()
      .p(3)
      .rounded(4)
      .cursor_pointer()
      .hover((style) => style.bg(colors.border))
      .tooltip(isCopied ? 'Copied' : `Copy the link to this ${what}`)
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        cx.write_to_clipboard(link);
        const copied = { id };
        this.copied = copied;
        cx.timer.after(COPIED_FOR, (cx) => {
          if (this.copied !== copied) return;
          this.copied = null;
          cx.notify();
        });
        cx.notify();
      })
      .child(svg(`mods/github/icons/${isCopied ? 'check' : 'link'}.svg`).size(12).text_color(isCopied ? colors.green : colors.muted));
  }

  /** The jobs that failed, each opening its log. */
  failedJobs(pr) {
    const { failed } = pr.jobs;
    const rest = failed.slice(JOBS);
    return [
      ...failed.slice(0, JOBS).map((job, i) =>
        h_flex()
          .id(`job-${pr.key}-${i}`)
          .flex_none()
          .max_w(190)
          .gap(3)
          .items_center()
          .text_color(colors.red)
          .rounded(3)
          .hover((style) => style.bg(`${colors.red}33`))
          .tooltip(`${job.name} failed · click for its log`)
          .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.onBrowse(job.url ?? `${pr.url}/checks`, cx);
          })
          .child(svg('mods/github/icons/close.svg').size(10).flex_none().text_color(colors.red))
          .child(div().min_w(0).truncate().child(job.name)),
      ),
      ...(rest.length ? [div().id(`jobs-${pr.key}`).text_color(colors.red).tooltip(rest.map((job) => job.name).join('\n')).child(`+${rest.length} failed`)] : []),
    ];
  }

  /** For a PR in a stack, `stackWork`: the sessions the stack's header names, `isStackReady` and `isStackQueued`: whether that says it of them all. */
  row(tab, pr, stackWork, isStackReady, isStackQueued) {
    const inStack = Boolean(stackWork);
    const isReady = readyIn([pr]) > 0;
    const isQueued = pr.queued && !isStackQueued;
    const isCard = isQueued || (isReady && !inStack);
    // The card's badge, or the stack's, already says it.
    const labels = pr.labels.filter((label) => label.tone !== 'queue');
    // A stack's header lists its closed sessions; its rows only tell the open ones apart.
    const own = this.agents.on([pr]).filter((one) => !inStack || !one.session.isClosed);
    // In a stack one session works on whole, the header says it once.
    const work = inStack && (stackWork.filter((one) => !one.session.isClosed).length < 2 || own[0]?.session.address === stackWork[0].session.address) ? [] : own;
    const { text, tickets } = splitTitle(pr);
    const about = [
      inStack ? `#${pr.number}` : `${pr.repo}#${pr.number}`,
      ...(tab === 'reviews' ? [pr.author.name] : []),
      ...tickets.slice(0, 1),
    ].join(' · ');
    return h_flex()
      .id(`row-${pr.key}`)
      .relative()
      .flex_none()
      .px(inStack && isCard ? 3 : inStack || isCard ? 8 : 16)
      .py(5)
      .gap(8)
      .items_start()
      .rounded(6)
      .when(isCard, (el) => el.mx(inStack ? 4 : 8).my(3).border(1).border_color(pr.queued ? TONES.queue : colors.green).bg(pr.queued ? queueTint() : readyTint()))
      .cursor_pointer()
      .hover((style) => style.bg(colors.raised))
      .tooltip(`${pr.title} · ${pr.branch} → ${pr.base} · Cmd-click opens GitHub`)
      .on_click((event, cx) => {
        if (event.modifiers?.platform || event.modifiers?.control) this.onBrowse(pr.url, cx);
        else this.onOpen(pr, cx);
      })
      .when(tab === 'reviews', (el) => el.on_hover((on, cx) => this.hover(pr.key, on, cx)))
      .child(div().flex_none().pt(5).child(ciDot(`ci-${pr.key}`, pr, 8)))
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
              .children(this.reviewButton(tab, pr.key, [pr]))
              .when(isReady && !isStackReady, (el) => el.child(inStack ? partPill('ready') : readyPill('Ready to merge')))
              .when(isQueued, (el) => el.child(queuePill('In merge queue')))
              .child(div().flex_none().text_size(10.5).text_color(colors.muted).child(age(this.isByDate(tab) ? (pr.createdAt ?? pr.updatedAt) : pr.updatedAt)))
              .when(!inStack, (el) => el.child(this.starButton(pr.key, [pr], 'PR')))
              .child(this.copyButton(pr.key, pr.url, 'PR'))
              .when(!inStack, (el) => el.child(this.refreshOne(tab, pr.key, [pr], 'PR'))),
          )
          .child(
            h_flex()
              .gap(8)
              .flex_wrap()
              .items_center()
              .text_size(11)
              .child(div().text_color(colors.muted).child(about))
              .when(pr.jobs?.running.length > 0, (el) => el.child(progressBar(`progress-${pr.key}`, pr.jobs)))
              .when(pr.jobs?.failed.length > 0, (el) => el.children(this.failedJobs(pr)))
              .children(labels.map((label) => labelText(label))),
          )
          .when(work.length > 0, (el) => el.child(this.agents.chips(pr.key, work))),
      )
      .when(!inStack && this.pulse?.key === pr.key, (el) => el.child(pulse()));
  }
}

/** GitHub's page for the stack; PRs only chained by their branches have none, so each one's link. */
const stackLink = (prs) => {
  const pr = prs.find((one) => one.stack);
  return pr ? pr.url.replace(/\/pull\/\d+$/, `/stack/${pr.stack}`) : prs.map((one) => one.url).join('\n');
};

// The only solid colours in a list, so what can go, or is going, stands out from everything that waits.
export const solidPill = (text, color, mark) =>
  h_flex().flex_none().h(18).px(7).gap(4).items_center().rounded(9).bg(color).text_size(10.5).font_semibold().text_color(colors.background)
    .child(mark.size(10).flex_none().text_color(colors.background))
    .child(text);
const readyPill = (text) => solidPill(text, colors.green, svg('mods/github/icons/check.svg'));
const queuePill = (text) => solidPill(text, TONES.queue, svg('mods/github/icons/spinner.svg').spin(1200));
const partPill = (text) =>
  div().flex_none().px(6).rounded(8).border(1).border_color(`${colors.green}80`).text_size(10.5).text_color(colors.green).child(text);
const readyTint = () => `${colors.green}1f`;
export const queueTint = () => `${TONES.queue}1f`;
// Black over whatever the stack's own colour is, so its header reads as the parent of its rows.
const HEADER_SHADE = '#00000040';

const pulse = () =>
  div().absolute().left(0).top(0).right(0).bottom(0).rounded(6).border(2).border_color(colors.accent).bg(`${colors.accent}2e`)
    .loop('opacity', { from: 0, to: 1, period: PULSE_FOR / 3 });

const some = (names) => names.slice(0, JOBS).join(', ') + (names.length > JOBS ? ` +${names.length - JOBS}` : '');

/** How far a CI run has got: passed in green, failed in red, the rest still to come. */
export function progressBar(id, { total, done, failed, running }) {
  const width = 72;
  // However little is left, some of the track stays bare.
  const part = (n) => Math.floor(((width - 6) * n) / Math.max(1, total));
  return h_flex()
    .id(id)
    .flex_none()
    .gap(5)
    .items_center()
    .tooltip(`${done} of ${total} jobs done · running: ${some(running)}`)
    .child(
      h_flex().w(width).h(5).flex_none().rounded(3).overflow_hidden().bg(colors.border)
        .child(div().h_full().w(part(done - failed.length)).bg(colors.green))
        .child(div().h_full().w(part(failed.length)).bg(colors.red)),
    )
    .child(div().text_size(10.5).text_color(colors.yellow).child(`${done}/${total}`));
}

/** A row led by the merge queue's spinner. */
const spinning = () =>
  h_flex().flex_none().gap(4).items_center().child(svg('mods/github/icons/spinner.svg').size(10).flex_none().text_color(TONES.queue).spin(1200));

export const labelText = ({ text, tone }) => (tone === 'queue' ? spinning() : div()).text_color(TONES[tone]).child(text);

export const chevron = (folded) =>
  svg(`mods/github/icons/${folded ? 'chevron' : 'chevron-down'}.svg`).size(11).flex_none().text_color(colors.muted);

export function ciDot(id, pr, size) {
  const [color, text] = CI[pr.ci];
  return div().id(id).size(size).rounded(size / 2).flex_none().bg(color).tooltip(text);
}
