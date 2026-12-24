// What the panel knows of each PR, once, whichever tab read it. Me and Reviews are views of it.
import { belongs } from './lists.js';

export const load = (name, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(name) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
};
export const save = (name, value) => {
  try {
    localStorage.setItem(name, JSON.stringify(value));
  } catch {}
};

export const TABS = ['me', 'reviews'];

/** Every `at` is when a read of GitHub began: of two reads that overlap, the one begun last is right. */
export class PrStore {
  constructor() {
    // By key: `{ pr, times, tabs }`. Reads differ in what they return, so each field has its own time.
    this.known = new Map();
    this.lists = {};
    this.me = '';
    this.views = {};
    this.unsaved = new Set();
    for (const tab of TABS) {
      const list = load(`list-${tab}`, null);
      if (!list) continue;
      const { me, prs, ...rest } = list;
      this.me = me;
      this.lists[tab] = rest;
      for (const pr of prs) this.put(pr, pr.at ?? list.started ?? list.at, { [tab]: true });
    }
    this.unsaved.clear();
  }

  get(key) {
    return this.known.get(key)?.pr ?? null;
  }

  /** `{ me, prs, missing, at }`, or null while nothing is known. */
  list(tab) {
    if (!this.views[tab]) {
      const prs = [...this.known.values()].filter((one) => one.tabs[tab]).map((one) => one.pr);
      this.views[tab] = { missing: 0, ...this.lists[tab], me: this.me, prs };
    }
    return this.lists[tab] || this.views[tab].prs.length ? this.views[tab] : null;
  }

  /** Takes these fields of a PR, and which tabs it is in, where nothing newer is known. */
  put({ at: _at, ...fields }, at, tabs = {}) {
    const one = this.known.get(fields.key) ?? { pr: { at: 0 }, times: {}, tabs: {} };
    const pr = { ...one.pr, at: Math.max(one.pr.at, at) };
    const now = { pr, times: { ...one.times }, tabs: { ...one.tabs } };
    const take = (into, values, prefix) => {
      for (const [name, value] of Object.entries(values)) {
        if (now.times[prefix + name] > at) continue;
        into[name] = value;
        now.times[prefix + name] = at;
      }
    };
    take(now.pr, fields, '');
    take(now.tabs, tabs, 'in ');
    this.known.set(fields.key, now);
    for (const tab of TABS) if (one.tabs[tab] || now.tabs[tab]) this.changed(tab);
  }

  /** The same for a PR that may not be known: a few fields alone are no PR. */
  patch(fields, at, tabs) {
    if (this.known.has(fields.key)) this.put(fields, at, tabs);
  }

  /** A whole tab, as the search returned it. */
  putList(tab, { me, prs, ...list }) {
    this.me = me;
    const found = new Set(prs.map((pr) => pr.key));
    for (const pr of this.list(tab)?.prs ?? []) if (!found.has(pr.key)) this.put({ key: pr.key }, list.started, { [tab]: false });
    for (const pr of prs) this.put(pr, list.started, { [tab]: true });
    this.lists[tab] = list;
    this.changed(tab);
    this.save();
  }

  /** The open PRs among `listed` and others of their stack; whatever isn't in `prs` is no longer open. */
  putStack(listed, { me, prs, at }) {
    this.me = me;
    const open = new Set(prs.map((pr) => pr.key));
    for (const pr of listed) if (!open.has(pr.key)) this.close(pr.key, at);
    for (const pr of prs) this.put(pr, at, tabsOf(pr, me));
    this.save();
  }

  /** One PR read in full. The caller saves, as many can come at once. */
  putDetail(detail) {
    const { me, readAt, state, summary, siblings } = detail;
    this.me = me;
    const isOpen = state === 'OPEN';
    this.put(summary, readAt, isOpen ? tabsOf(summary, me) : { me: false, reviews: false });
    for (const one of siblings) if (one.state !== 'OPEN') this.close(one.key, readAt);
  }

  close(key, at) {
    this.patch({ key }, at, { me: false, reviews: false });
  }

  changed(tab) {
    this.views[tab] = null;
    this.unsaved.add(tab);
  }

  save() {
    for (const tab of this.unsaved) if (this.list(tab)) save(`list-${tab}`, this.list(tab));
    this.unsaved.clear();
  }
}

const tabsOf = (pr, me) => Object.fromEntries(TABS.map((tab) => [tab, belongs(tab, pr, me)]));
