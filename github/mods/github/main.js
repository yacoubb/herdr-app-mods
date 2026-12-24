import { View, div, svg } from 'gpui-kit';
import { h_flex, v_flex, InputState, Input } from 'gpui-base';
import { appHome, exec, readTextFile, shared, checking } from 'herdr';
import { openOutside } from './browse.js';
import { config, configure, howToRefer } from './config.js';
import { ListTabs, tabBar } from './list-view.js';
import { panelShown } from './place.js';
import { PrStore, load, save } from './store.js';
import { QueueTab } from './queue.js';
import { DetailView } from './detail-view.js';
import { colors, readColors } from './colors.js';
import { parseReference, shortRef } from './refs.js';
import { fetchPullRequest } from './data.js';
import { fetchStack, stackPulls } from './lists.js';

const REFRESH_EVERY = 60_000;
// Sooner once another tab has read something newer about the PR shown.
const CATCH_UP_EVERY = 10_000;
// What the PR tab takes from the store; the rest goes with the comments, checks and files it shows.
const SHARED = ['title', 'draft', 'queued', 'conflict', 'decision', 'requests', 'requested', 'reviews', 'mine'];
const REMEMBERED = 150;
// Listed PRs with activity this recent are read before they are opened.
const PRELOAD_SINCE = 3 * 86_400_000;
const PRELOAD_MOST = 100;
const PRELOAD_AT_ONCE = 4;

export default class GitHub extends View {
  init(_props, cx) {
    // A mod can't wait for a file while it loads, so the panel is made once its settings are read.
    if (checking()) return this.begin(cx);
    cx.spawn(async (cx) => {
      let problem = null;
      try {
        configure(await readTextFile(`${appHome()}/mods/github/config.json`));
      } catch (error) {
        problem = error.message;
      }
      this.begin(cx);
      this.problem = problem;
      cx.notify();
    });
  }

  begin(cx) {
    this.isReady = true;
    this.ref = null;
    this.pr = null;
    // PRs as last read, by key, the latest read last: shown at once when reopened, while their newer state loads.
    this.seen = new Map();
    // The activity each listed PR was last preloaded for, so a failure waits for the next one.
    this.preloaded = new Map();
    this.error = null;
    this.pending = false;
    this.tried = 0;
    this.request = 0;
    this.openSeen = null;
    this.view = load('view', 'me');
    if (this.view === 'queue' && !config.mergeQueue) this.view = 'me';
    const openPr = (key, cx) => {
      this.choose(key, cx);
      this.show('pr', cx);
    };
    this.store = new PrStore();
    this.lists = new ListTabs(this.store, (pr, cx) => openPr(pr.key, cx), (url, cx) => this.browse(url, cx));
    this.queue = new QueueTab(this.lists, { onOpen: (pr, cx) => openPr(pr.key, cx), onBrowse: (url, cx) => this.browse(url, cx), onLeft: (key, cx) => this.reread(key, cx) });
    this.detail = new DetailView({
      openPr,
      reveal: (stack, cx) => this.reveal(stack, cx),
      openRef: (url, cx) => {
        const ref = parseReference(url);
        if (ref) this.go(ref.key, cx);
        return Boolean(ref);
      },
      browse: (url, cx) => this.browse(url, cx),
      copy: (url, cx) => cx.write_to_clipboard(url),
      onChanged: (key, cx) => {
        this.reread(key, cx);
        this.queue.refresh(cx);
      },
    });
    this.recent = load('recent', []).filter((key) => parseReference(key)).slice(0, 12);
    // Me and Reviews are searched as it is typed; it stays while a PR found is looked at.
    this.search = InputState.new({ placeholder: config.defaultRepo ? 'Search, or a PR number and Enter to open it' : 'Search, or a PR link and Enter to open it' });
    this.search.on('change', (_event, cx) => this.lists.search(this.search.value(), cx));
    this.search.on('submit', (_event, cx) => {
      const value = this.search.value();
      if (!parseReference(value)) return;
      this.clearSearch(cx);
      this.go(value, cx);
    });
    this.input = InputState.new({ placeholder: config.defaultRepo ? 'Open a PR: 123, repo#123 or a link' : 'Open a PR: owner/repo#123 or a link' });
    this.input.on('submit', (_event, cx) => {
      const value = this.input.value();
      this.typo = Boolean(value.trim()) && !parseReference(value);
      if (value.trim() && !this.typo) this.go(value, cx);
      cx.notify();
    });
    if (!checking()) {
      const initial = shared('github.open');
      this.openSeen = initial?.at;
      // A link clicked while the panel was closed opens on its PR; a restart keeps the tab last used.
      const clicked = initial?.at && ![null, initial.at].includes(load('openSeen', null));
      save('openSeen', initial?.at ?? null);
      if (clicked) this.go(initial.key, cx);
      else if (this.recent[0]) this.choose(this.recent[0], cx);
      this.lists.start(cx);
      if (panelShown()) this.queue.refreshIfDue(this.view === 'queue', cx);
      cx.timer.every(5000, (cx) => {
        if (!panelShown()) return;
        if (this.view === 'pr') this.refreshIfDue(cx);
        this.queue.refreshIfDue(this.view === 'queue', cx);
        this.preload(cx);
      });
    }
  }

  clearSearch(cx) {
    this.search.set_value('');
    this.lists.search('', cx);
  }

  show(view, cx) {
    this.view = view;
    save('view', view);
    if (!checking()) {
      this.lists.refreshIfDue(view, cx);
      if (view === 'pr') this.refreshIfDue(cx);
      if (view === 'queue') this.queue.refreshIfDue(true, cx);
    }
    cx.notify();
  }

  /** Follows a reference: a listed stack is shown in its tab, anything else in the PR tab. */
  go(value, cx) {
    const ref = parseReference(value);
    const stack = ref && this.lists.findStack(ref);
    if (stack) return this.reveal(stack, cx);
    this.choose(value, cx);
    this.show('pr', cx);
  }

  reveal(stack, cx) {
    // What is searched for may leave the stack out.
    this.clearSearch(cx);
    this.show(stack.tab, cx);
    this.lists.reveal(stack, cx);
  }

  /** Shows the stack numbered `ref.number`, one the lists don't know yet; false when there is none. */
  async openStack(ref, isCurrent, cx) {
    const pulls = await stackPulls(exec, ref);
    if (!pulls?.length || !isCurrent()) return false;
    this.recent = this.recent.filter((key) => key !== ref.key);
    save('recent', this.recent);
    const bottom = { ...ref, number: String(pulls[0]), key: `${ref.owner}/${ref.repo}/${pulls[0]}` };
    const found = await fetchStack(exec, bottom);
    if (!isCurrent()) return true;
    this.pending = false;
    this.store.putStack([], found);
    const stack = this.lists.findStack(ref);
    if (stack) {
      // The PR tab has nothing to show for a stack's number.
      this.ref = null;
      this.input.set_value('');
      this.reveal(stack, cx);
    } else this.choose(found.prs[0]?.key ?? bottom.key, cx);
    return true;
  }

  choose(value, cx) {
    const ref = parseReference(value);
    if (!ref) {
      this.error = `Enter ${howToRefer()} or a PR link.`;
      cx.notify();
      return;
    }
    if (ref.key !== this.ref?.key) {
      this.pr = this.seen.get(ref.key) ?? null;
      this.detail.reset();
      if (this.pr) this.detail.loadMedia(ref, this.pr, cx);
    }
    this.ref = ref;
    // The PR says which it is; the bar is free for the next one.
    this.input.set_value('');
    this.typo = false;
    this.input.blur();
    this.recent = [ref.key, ...this.recent.filter((key) => key !== ref.key)].slice(0, 12);
    save('recent', this.recent);
    this.refresh(cx);
  }

  /** Reads a PR again where it is shown: with its stack in the lists, and in the PR tab. */
  reread(key, cx) {
    if (key === this.ref?.key) this.refresh(cx);
    this.lists.refreshPr(key, cx);
  }

  refreshIfDue(cx) {
    const wait = this.isBehind() ? CATCH_UP_EVERY : REFRESH_EVERY;
    if (!this.pending && Date.now() - this.tried >= wait) this.refresh(cx);
  }

  /** Whether another tab has read something of the shown PR that its comments, checks or files don't have yet. */
  isBehind() {
    const known = this.pr && this.store.get(this.pr.key);
    return Boolean(known) && (known.updatedAt > this.pr.updatedAt || ['head', 'ci', 'queued'].some((name) => known[name] !== this.pr[name]));
  }

  /** The PR as read in full, with what any tab has read since; not across commits, which its files and checks belong to. */
  shown() {
    const known = this.store.get(this.pr.key);
    if (known?.head !== this.pr.head) return this.pr;
    return { ...this.pr, ...Object.fromEntries(SHARED.map((name) => [name, known[name]])) };
  }

  /** Reads the recently active PRs of both lists that are new or changed since they were last read. */
  preload(cx) {
    if (this.preloading) return;
    const listed = ['me', 'reviews'].flatMap((tab) => this.lists.data[tab]?.prs ?? []);
    const due = listed
      .filter((pr) => Date.now() - Date.parse(pr.updatedAt) < PRELOAD_SINCE)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, PRELOAD_MOST)
      .filter((pr) => pr.key !== this.ref?.key && this.preloaded.get(pr.key) !== pr.updatedAt && !(this.seen.get(pr.key)?.updatedAt >= pr.updatedAt));
    if (!due.length) return;
    this.preloading = true;
    const next = async () => {
      for (let pr = due.shift(); pr; pr = due.shift()) {
        this.preloaded.set(pr.key, pr.updatedAt);
        try {
          this.remember(await fetchPullRequest(exec, parseReference(pr.key)));
        } catch {
          // Opening the PR reads it again and says what's wrong.
        }
      }
    };
    cx.spawn(async (cx) => {
      await Promise.all(Array.from({ length: PRELOAD_AT_ONCE }, next));
      this.preloading = false;
      this.store.save();
      cx.notify();
    });
  }

  remember(pr) {
    this.store.putDetail(pr);
    if (this.seen.get(pr.key)?.readAt > pr.readAt) return;
    this.seen.delete(pr.key);
    this.seen.set(pr.key, pr);
    if (this.seen.size > REMEMBERED) this.seen.delete(this.seen.keys().next().value);
  }

  /** Keeps showing the PR while its newer state loads. */
  refresh(cx) {
    if (!this.ref || checking()) return;
    const ref = this.ref;
    const request = ++this.request;
    this.pending = true;
    this.tried = Date.now();
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const pr = await fetchPullRequest(exec, ref);
        this.remember(pr);
        this.store.save();
        if (request !== this.request) return;
        this.pr = pr;
        this.detail.loadMedia(ref, pr, cx);
      } catch (error) {
        if (request !== this.request) return;
        const isStack =
          /Could not resolve to a PullRequest/.test(error.message) &&
          (await this.openStack(ref, () => request === this.request, cx).catch(() => false));
        if (isStack || request !== this.request) return;
        this.error = error.message;
      }
      this.pending = false;
      cx.notify();
    });
    cx.notify();
  }

  browse(url, cx) {
    if (!/^https?:\/\//i.test(url)) return;
    cx.spawn(async (cx) => {
      try {
        await openOutside(url);
      } catch (error) {
        this.error = error.message;
        cx.notify();
      }
    });
  }

  render(cx) {
    readColors();
    if (!this.isReady) return v_flex().size_full().bg(colors.background);
    const request = shared('github.open');
    if (!checking() && request?.at && request.at !== this.openSeen) {
      this.openSeen = request.at;
      save('openSeen', request.at);
      // Following it redraws, which a draw may not ask for; a task starts inside the draw until its first await.
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        this.go(request.key, cx);
      });
    }
    this.lists.agents.look();
    return v_flex()
      .id('github-panel')
      .size_full()
      .min_w(0)
      .bg(colors.background)
      .text_color(colors.foreground)
      .child(
        h_flex()
          .flex_none()
          .h(40)
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(colors.border)
          .child(tabBar(this.view, this.lists, this.queue.count, (view, cx) => this.show(view, cx)))
          .child(div().flex_1())
          .when(this.view === 'queue', (el) => el.child(this.queue.buttons()))
          .when(this.view in this.lists.data, (el) => el.child(this.lists.groupButton(this.view)).child(this.lists.refreshButton(this.view)))
          .when(this.view === 'pr' && Boolean(this.ref), (el) =>
            el.child(
              h_flex()
                .id('refresh')
                .gap(5)
                .items_center()
                .px(8)
                .py(5)
                .rounded(5)
                .text_size(11)
                .text_color(colors.muted)
                .cursor_pointer()
                .hover((style) => style.bg(colors.border))
                .tooltip(this.pr ? `Updated ${new Date(this.pr.fetchedAt).toLocaleTimeString()} · click to refresh` : 'Refresh')
                .on_click((_e, cx) => this.refresh(cx))
                .child(
                  svg('mods/github/icons/refresh.svg')
                    .size(12)
                    .text_color(this.pending ? colors.accent : colors.muted)
                    .when(this.pending, (el) => el.spin(900)),
                )
                .child(this.pending ? 'Refreshing…' : 'Refresh'),
            ),
          ),
      )
      .when(Boolean(this.problem), (el) => el.child(div().px(12).pt(10).text_size(12).text_color(colors.red).child(this.problem)))
      .child(this.view in this.lists.data ? this.searchBar() : this.openBar())
      .child(this.view === 'pr' ? this.pullRequest() : this.view === 'queue' ? this.queue.render() : this.lists.render(this.view));
  }

  /** Narrows Me and Reviews to what is typed. */
  searchBar() {
    const { view, lists } = this;
    const other = view === 'me' ? 'reviews' : 'me';
    const isSearching = lists.words.length > 0;
    const listed = lists.data[view]?.prs.length ?? 0;
    const elsewhere = isSearching ? lists.countFound(other) : 0;
    return v_flex()
      .flex_none()
      .mx(12)
      .mt(10)
      .gap(4)
      .on_key_down((event, cx) => {
        if (event.key !== 'escape' || !isSearching) return;
        this.clearSearch(cx);
        cx.stop_propagation();
      })
      .child(
        h_flex()
          .h(30)
          .px(8)
          .gap(6)
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(isSearching ? colors.accent : colors.border)
          .child(svg('mods/github/icons/search.svg').size(13).flex_none().text_color(colors.muted))
          .child(Input.new(this.search).flex_1().h_full().text_size(12).text_color(colors.foreground))
          .when(isSearching, (el) =>
            el
              .child(div().flex_none().text_size(11).text_color(colors.muted).child(`${lists.countFound(view)} of ${listed}`))
              .child(
                div().id('search-clear').flex_none().p(3).rounded(4).cursor_pointer().tooltip('Clear (Esc)').hover((style) => style.bg(colors.border))
                  .on_click((_e, cx) => this.clearSearch(cx))
                  .child(svg('mods/github/icons/close.svg').size(11).text_color(colors.muted)),
              ),
          ),
      )
      .when(elsewhere > 0, (el) =>
        el.child(
          div().id('search-other').text_size(11).text_color(colors.accent).cursor_pointer()
            .on_click((_e, cx) => this.show(other, cx))
            .child(`${elsewhere} more in ${other === 'me' ? 'Me' : 'Reviews'}`),
        ),
      );
  }

  /** Opens any PR by its number, from the tabs that have nothing to search. */
  openBar() {
    return v_flex()
      .flex_none()
      .mx(12)
      .mt(10)
      .gap(4)
      .child(
        h_flex()
          .h(30)
          .px(8)
          .gap(6)
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(this.typo ? colors.red : colors.border)
          .child(svg('mods/github/icons/search.svg').size(13).flex_none().text_color(colors.muted))
          .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(colors.foreground)),
      )
      .when(this.typo, (el) => el.child(div().text_size(11.5).text_color(colors.red).child(`Type ${howToRefer()} or a PR link.`)));
  }

  /** The shown PR's stack, bottom first, with what the lists know of each PR, and where it is listed. */
  stack() {
    const { key, siblings } = this.pr;
    const listed = this.lists.stackOf(key);
    const known = new Map(listed.map((pr) => [pr.key, pr]));
    const prs = siblings.map((pr) => ({ ...pr, ...known.get(pr.key), head: pr.head }));
    for (const pr of listed) if (!siblings.some((one) => one.key === pr.key)) prs.push(pr);
    return { prs, listed: prs.length ? this.lists.locate([key, ...prs.map((pr) => pr.key)]) : null };
  }

  /** The sessions on the shown PR, or on the stack it belongs to. */
  agentChips() {
    const { agents } = this.lists;
    const own = agents.on([this.pr]);
    return agents.chips('pr', own.length ? own : agents.on(this.lists.stackOf(this.pr.key)));
  }

  pullRequest() {
    const note = (text, color) => div().text_size(12).text_color(color).child(text);
    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        v_flex()
          .id(`github-scroll-${this.ref?.key ?? 'none'}`)
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(12)
          .gap(12)
          .when(Boolean(this.error), (el) => el.child(note(this.error, colors.red)))
          .when(!this.ref, (el) =>
            el.child(note(`Cmd/Ctrl-click a PR link, or type ${howToRefer()} or a link above.`, colors.muted)),
          )
          .when(Boolean(this.ref) && !this.pr && this.pending, (el) => el.child(note(`Loading ${this.ref.repo}#${this.ref.number}…`, colors.muted)))
          .when(Boolean(this.pr), (el) => el.child(this.detail.render(this.shown(), this.stack(), this.agentChips())))
          .when(this.recent.length > 0, (el) => el.child(this.recents())),
      );
  }

  recents() {
    return h_flex()
      .gap(6)
      .flex_wrap()
      .items_center()
      .child(div().text_size(11).text_color(colors.muted).child('Recent'))
      .children(
        this.recent.map((key) => {
          const ref = parseReference(key);
          const current = key === this.ref?.key;
          return div()
            .id(`recent-${key}`)
            .px(6)
            .py(2)
            .rounded(4)
            .text_size(11)
            .cursor_pointer()
            .bg(current ? colors.border : colors.raised)
            .text_color(current ? colors.accent : colors.muted)
            .hover((style) => style.bg(colors.border))
            .on_click((_e, cx) => this.choose(key, cx))
            .child(shortRef(ref));
        }),
      );
  }
}
