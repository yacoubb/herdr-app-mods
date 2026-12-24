// The Me and Reviews lists: what GitHub returns, turned into sections of stacks and single PRs.
import { isTrunk, ticketPattern } from './config.js';
import { CONTEXT, checksOf, ciOf, progressOf, verdictOf } from './checks.js';

const DAY = 86_400_000;
const OLD_AFTER = 30 * DAY;
const PAGE = 50;
const MAX_PAGES = 4;

export const PERSON = '__typename login ... on User { name }';
const PR_FIELDS = `id number title url isDraft isInMergeQueue mergeable reviewDecision updatedAt
  state createdAt stack { number } viewerLatestReviewRequest { id }
  baseRefName headRefName headRefOid repository { nameWithOwner } author { ${PERSON} } assignees(first: 1) { nodes { login name } }
  statusCheckRollup { state }
  reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login name } ... on Team { slug } } } }
  latestReviews(first: 20) { nodes { state author { ${PERSON} } commit { oid } } }
  viewerLatestReview { state commit { oid } }
  reviewThreads(last: 100) { nodes { isResolved } }`;
const SEARCH = `query($q: String!, $after: String) { viewer { login }
  search(query: $q, type: ISSUE, first: ${PAGE}, after: $after) {
    issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${PR_FIELDS} } } } }`;
// The stack one of its PRs belongs to, for PRs added since, and the PRs already listed: a chain of branches needn't be a stack on GitHub.
const STACK = `query($owner: String!, $repo: String!, $number: Int!, $ids: [ID!]!) { viewer { login }
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    ${PR_FIELDS} stack { entries(first: 50) { nodes { pullRequest { ${PR_FIELDS} } } } } } }
  nodes(ids: $ids) { ... on PullRequest { ${PR_FIELDS} } } }`;
const THREADS = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id
  reviewThreads(last: 100) { nodes { isResolved
    first: comments(first: 1) { nodes { author { ${PERSON} } } }
    last: comments(last: 1) { nodes { author { ${PERSON} } } } } } } } }`;
// A commit can hold more than 100 check runs, so both ends are read.
const CHECKS = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id
  statusCheckRollup { state contexts(first: 100) { nodes { ${CONTEXT} } } latest: contexts(last: 100) { nodes { ${CONTEXT} } } } } } }`;
const CHECKS_AT_ONCE = 10;

export const SECTIONS = {
  me: [
    ['needs', 'Needs you'],
    ['ready', 'Ready to merge'],
    ['waiting', 'Waiting on review'],
    ['old', 'Older'],
  ],
  reviews: [
    ['todo', 'To review'],
    ['new', 'New since your review'],
    ['waiting', 'Reviewed, waiting on author'],
    ['old', 'Older'],
  ],
};

/** How a tab can be grouped: `[id, its name, what it does]`, in the order the panel's button goes through them. */
const BY_STATUS = ['status', 'By status', 'Grouped by status'];
const BY_DATE = ['date', 'By date', 'Grouped by when they were opened, newest first'];
const BY_PERSON = ['person', 'By assignee', 'Grouped by assignee, or by author when nobody is assigned'];
export const GROUPINGS = { me: [BY_STATUS, BY_DATE], reviews: [BY_STATUS, BY_PERSON, BY_DATE] };

let lastRead = 0;
/** The time a read of GitHub begins, never the same twice: it decides which of two reads is newer. */
export const beginRead = () => (lastRead = Math.max(Date.now(), lastRead + 1));

// GitHub's own stacks aren't on for everyone; without them, PRs are chained by their branches.
let hasStacks = true;
function withoutStacks(query) {
  const at = /\bstack \{/.exec(query);
  if (!at) return query;
  let end = at.index + at[0].length;
  for (let depth = 1; depth; end++) depth += { '{': 1, '}': -1 }[query[end]] ?? 0;
  return withoutStacks(query.slice(0, at.index) + query.slice(end));
}

export async function graphql(exec, query, fields, typed = []) {
  const asked = hasStacks ? query : withoutStacks(query);
  const args = ['api', 'graphql', '-f', `query=${asked}`, ...fields.flatMap((field) => ['-f', field]), ...typed.flatMap((field) => ['-F', field])];
  const result = await exec('gh', args, { timeout: 60_000 });
  if (result.code !== 0 && hasStacks && /Field 'stack' doesn't exist/.test(result.stdout + result.stderr)) {
    hasStacks = false;
    return graphql(exec, query, fields, typed);
  }
  if (result.code !== 0) throw new Error((result.stderr || result.stdout || 'GitHub request failed').trim());
  return JSON.parse(result.stdout).data;
}

async function search(exec, q) {
  const found = { me: '', total: 0, prs: [] };
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await graphql(exec, SEARCH, [`q=${q} is:pr is:open archived:false sort:updated-desc`, ...(after ? [`after=${after}`] : [])]);
    found.me = data.viewer.login;
    found.total = data.search.issueCount;
    // The search lags behind: what it finds may have been merged since.
    found.prs.push(...data.search.nodes.filter((pr) => pr?.id && pr.state === 'OPEN'));
    if (!data.search.pageInfo.hasNextPage) break;
    after = data.search.pageInfo.endCursor;
  }
  return found;
}

export const person = (who) => ({ login: who?.login ?? who?.slug ?? 'ghost', name: who?.name?.trim().split(/\s+/)[0] || who?.login || who?.slug || 'someone' });
/** Changes whenever a PR's open threads may have. */
export const stampOf = (pr) => `${pr.updatedAt}/${openThreads(pr)}`;
const openThreads = (pr) => pr.reviewThreads.nodes.filter((thread) => !thread.isResolved).length;

/**
 * Who opened and who last spoke in each open thread. Nesting comments in the search costs ~50 API points a page,
 * so only PRs with open threads are asked about, and only when they changed since `known`.
 */
async function addThreads(exec, prs, known) {
  const before = new Map(known.map((pr) => [pr.id, pr]));
  const stale = [];
  for (const pr of prs) {
    pr.stamp = stampOf(pr);
    const old = before.get(pr.id);
    if (!openThreads(pr)) pr.threads = [];
    else if (old?.stamp === pr.stamp) pr.threads = old.threads;
    else stale.push(pr);
  }
  for (let i = 0; i < stale.length; i += 20) {
    const batch = stale.slice(i, i + 20);
    const data = await graphql(exec, THREADS, batch.map((pr) => `ids[]=${pr.id}`));
    const byId = new Map(data.nodes.filter(Boolean).map((node) => [node.id, node.reviewThreads.nodes]));
    for (const pr of batch) {
      pr.threads = (byId.get(pr.id) ?? [])
        .filter((thread) => !thread.isResolved)
        .map((thread) => ({ by: person(thread.first.nodes[0]?.author), last: person(thread.last.nodes[0]?.author) }));
    }
  }
}

const inBatches = (items, size) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** `{ ci, jobs }` by PR id, for PRs whose CI hasn't simply passed. One GitHub doesn't answer for is left out. */
export async function fetchChecks(exec, ids) {
  const answers = await Promise.all(inBatches(ids, CHECKS_AT_ONCE).map((batch) => graphql(exec, CHECKS, batch.map((id) => `ids[]=${id}`))));
  const found = new Map();
  for (const node of answers.flatMap((data) => data.nodes)) {
    const rollup = node?.statusCheckRollup;
    if (!rollup?.contexts) continue;
    const checks = checksOf([...rollup.contexts.nodes, ...rollup.latest.nodes]);
    found.set(node.id, { ci: verdictOf(checks, rollup.state), jobs: progressOf(checks) });
  }
  return found;
}

/** Everything about these PRs the search itself doesn't return. */
async function addDetails(exec, prs, known) {
  const unsettled = prs.filter((pr) => !['none', 'passed'].includes(ciOf(pr.statusCheckRollup?.state)));
  const [checks] = await Promise.all([fetchChecks(exec, unsettled.map((pr) => pr.id)), addThreads(exec, prs, known)]);
  for (const pr of prs) pr.progress = checks.get(pr.id);
}

/** The PRs of one tab, slimmed to what the list shows. `known` is the previous result's `prs`. */
export async function fetchList(exec, tab, known = []) {
  // GitHub drops a request once the review is in, so reviewed PRs need their own search.
  const searches = tab === 'me' ? ['author:@me'] : ['review-requested:@me -author:@me', 'reviewed-by:@me -author:@me'];
  const results = await Promise.all(searches.map((q) => search(exec, q)));
  const unique = [...new Map(results.flatMap((r) => r.prs).map((pr) => [pr.id, pr])).values()];
  await addDetails(exec, unique, known);
  return { me: results[0].me, prs: unique.map(slim), missing: results.reduce((n, r) => n + Math.max(0, r.total - r.prs.length), 0) };
}

/** One stack's open PRs as they are now. `ref` is any PR in it, `listed` the ones already known. */
export async function fetchStack(exec, ref, listed = []) {
  const at = beginRead();
  const ids = listed.length ? listed.map((pr) => `ids[]=${pr.id}`) : ['ids[]'];
  const data = await graphql(exec, STACK, [`owner=${ref.owner}`, `repo=${ref.repo}`, ...ids], [`number=${ref.number}`]);
  const one = data.repository.pullRequest;
  const found = [one, ...(one.stack?.entries.nodes.map((entry) => entry.pullRequest) ?? []), ...data.nodes];
  const open = [...new Map(found.filter((pr) => pr?.state === 'OPEN').map((pr) => [pr.id, pr])).values()];
  await addDetails(exec, open, listed);
  return { me: data.viewer.login, prs: open.map(slim), at };
}

/** The numbers of the PRs in the stack numbered `ref.number`, bottom first; null when there is no such stack. */
export async function stackPulls(exec, ref) {
  const result = await exec('gh', ['api', `repos/${ref.owner}/${ref.repo}/stacks/${ref.number}`], { timeout: 30_000 });
  if (result.code !== 0) return null;
  return JSON.parse(result.stdout).pull_requests.map((pr) => pr.number);
}

/** Whether a PR belongs in a tab, by the same rule as the tab's searches. */
export const belongs = (tab, pr, me) => (tab === 'me' ? pr.author.login === me : pr.author.login !== me && (pr.requested || Boolean(pr.mine)));

/** A PR as the lists show it. */
export const slim = (pr) => ({
  id: pr.id,
  stamp: pr.stamp,
  threads: pr.threads,
  key: `${pr.repository.nameWithOwner}/${pr.number}`,
  repo: pr.repository.nameWithOwner.split('/')[1],
  number: pr.number,
  stack: pr.stack?.number ?? null,
  title: pr.title,
  url: pr.url,
  author: person(pr.author),
  // Few PRs here are assigned to anyone; whoever opened one is then who it's with.
  owner: person(pr.assignees?.nodes[0] ?? pr.author),
  base: pr.baseRefName,
  branch: pr.headRefName,
  createdAt: pr.createdAt,
  updatedAt: pr.updatedAt,
  draft: pr.isDraft,
  queued: pr.isInMergeQueue,
  conflict: pr.mergeable === 'CONFLICTING',
  ci: pr.progress?.ci ?? ciOf(pr.statusCheckRollup?.state),
  jobs: pr.progress?.jobs ?? null,
  decision: pr.reviewDecision,
  head: pr.headRefOid,
  requests: pr.reviewRequests.nodes.map((node) => person(node.requestedReviewer)),
  reviews: pr.latestReviews.nodes.map((r) => ({ state: r.state, by: person(r.author), onHead: r.commit?.oid === pr.headRefOid })),
  mine: pr.viewerLatestReview && { state: pr.viewerLatestReview.state, onHead: pr.viewerLatestReview.commit?.oid === pr.headRefOid },
  requested: Boolean(pr.viewerLatestReviewRequest),
});

export const names = (people) => [...new Set(people.map((p) => p.name))].join(', ');

export function isApproved(pr) {
  if (pr.decision) return pr.decision === 'APPROVED';
  const states = pr.reviews.map((r) => r.state);
  return states.includes('APPROVED') && !states.includes('CHANGES_REQUESTED');
}

/** My PR: whose move it is, and short labels ({text, tone}) saying why. */
export function judgeMine(pr, me) {
  const labels = [];
  const add = (text, tone) => labels.push({ text, tone });
  const others = pr.reviews.filter((r) => r.by.login !== me);
  const toAnswer = pr.threads.filter((t) => t.last.login !== me);
  const answered = pr.threads.filter((t) => t.last.login === me && t.by.login !== me);
  const changes = others.filter((r) => r.state === 'CHANGES_REQUESTED');
  const unpushed = changes.filter((r) => r.onHead);
  const approved = isApproved(pr);

  if (pr.draft) add('draft', 'muted');
  if (pr.queued) add('in merge queue', 'queue');
  // With the jobs known, the row names the failed ones and draws the progress.
  if (pr.ci === 'failed' && !pr.jobs?.failed.length) add('CI failed', 'bad');
  if (pr.ci === 'running' && !pr.jobs?.running.length) add('CI running', 'wait');
  if (pr.conflict) add('conflicts', 'bad');
  if (toAnswer.length) add(`${toAnswer.length} to answer (${names(toAnswer.map((t) => t.last))})`, 'act');
  if (approved) add(`approved by ${names(others.filter((r) => r.state === 'APPROVED').map((r) => r.by)) || 'reviewer'}`, 'good');
  else if (unpushed.length) add(`changes requested by ${names(unpushed.map((r) => r.by))}`, 'act');
  else if (changes.length) add(`changes pushed, waiting on ${names(changes.map((r) => r.by))}`, 'wait');
  else if (answered.length && !toAnswer.length) add(`answered, waiting on ${names(answered.map((t) => t.by))}`, 'wait');
  else if (!toAnswer.length) {
    const commented = others.filter((r) => r.state === 'COMMENTED');
    if (commented.length) add(`commented by ${names(commented.map((r) => r.by))}`, 'wait');
    else if (pr.requests.length) add(`waiting on ${names(pr.requests)}`, 'muted');
    else if (!pr.draft) add('no reviewer', 'wait');
  }

  const blocked = pr.ci === 'failed' || pr.conflict || unpushed.length > 0;
  const ready = approved && !blocked && pr.ci !== 'running';
  // Approving over open comments leaves them to me: they stay labelled, but don't hold the merge.
  return { state: pr.draft ? 'waiting' : ready ? 'ready' : blocked || toAnswer.length ? 'needs' : 'waiting', labels, toAnswer: toAnswer.length, approved };
}

/** Someone else's PR: what I owe it. */
export function judgeReview(pr, me) {
  const labels = [];
  const add = (text, tone) => labels.push({ text, tone });
  const replies = pr.threads.filter((t) => t.by.login === me && t.last.login !== me).length;
  const verdict = { APPROVED: 'you approved', CHANGES_REQUESTED: 'you requested changes', DISMISSED: 'your review was dismissed' };

  if (pr.draft) add('draft', 'muted');
  if (pr.queued) add('in merge queue', 'queue');
  if (pr.requested) add(pr.mine ? 're-requested' : 'not reviewed', 'act');
  if (pr.mine) {
    add(verdict[pr.mine.state] ?? 'you commented', pr.mine.state === 'APPROVED' ? 'good' : 'muted');
    if (!pr.mine.onHead) add('new commits', 'act');
  }
  if (replies) add(`${replies} ${replies === 1 ? 'reply' : 'replies'} to you`, 'act');
  const approvers = pr.reviews.filter((r) => r.state === 'APPROVED' && r.by.login !== me).map((r) => r.by);
  if (approvers.length) add(`approved by ${names(approvers)}`, 'good');
  // With the jobs known, the row names the failed ones and draws the progress.
  if (pr.ci === 'failed' && !pr.jobs?.failed.length) add('CI failed', 'bad');
  if (pr.ci === 'running' && !pr.jobs?.running.length) add('CI running', 'wait');
  if (pr.conflict) add('conflicts', 'bad');

  const state = pr.requested ? 'todo' : (pr.mine && !pr.mine.onHead) || replies ? 'new' : 'waiting';
  return { state, labels, toAnswer: replies, approved: isApproved(pr) };
}

/** Chains PRs whose base is another listed PR's branch; each stack is listed bottom first. */
export function stacksOf(prs) {
  const byBranch = new Map(prs.filter((pr) => !isTrunk(pr.branch)).map((pr) => [`${pr.repo}:${pr.branch}`, pr]));
  const above = new Map();
  const roots = [];
  for (const pr of prs) {
    const below = byBranch.get(`${pr.repo}:${pr.base}`);
    if (!below || below === pr) roots.push(pr);
    else above.set(below.key, [...(above.get(below.key) ?? []), pr]);
  }
  const walk = (pr) => [pr, ...(above.get(pr.key) ?? []).sort((a, b) => a.number - b.number).flatMap(walk)];
  return roots.map(walk);
}

/** `[{ id, name, groups: [{ key, prs, updatedAt }] }]`, empty sections left out. */
export function sectionsOf(tab, list, now = Date.now()) {
  const judge = tab === 'me' ? judgeMine : judgeReview;
  const order = SECTIONS[tab].map(([id]) => id);
  const groups = stacksOf(list.prs).map((stack) => {
    const byBranch = new Map();
    const prs = stack.map((pr) => {
      const judged = { ...pr, ...judge(pr, list.me) };
      // Merging goes bottom up, so an approved PR over an unready one still waits.
      const below = byBranch.get(pr.base);
      if (judged.state === 'ready' && below && below.state !== 'ready') judged.state = judged.toAnswer ? 'needs' : 'waiting';
      byBranch.set(pr.branch, judged);
      return judged;
    });
    const updatedAt = prs.map((pr) => pr.updatedAt).sort().at(-1);
    const old = now - Date.parse(updatedAt) > OLD_AFTER;
    const section = old ? 'old' : order.find((id) => prs.some((pr) => pr.state === id));
    // A PR cached by an older version has no opening time.
    const openedAt = prs.map((pr) => pr.createdAt ?? pr.updatedAt).sort().at(-1);
    return { key: prs[0].key, prs, updatedAt, openedAt, section };
  });
  groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return SECTIONS[tab]
    .map(([id, name]) => ({ id, name, groups: groups.filter((group) => group.section === id) }))
    .filter((section) => section.groups.length);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Sections by local opening time, newest first: days, then weeks from Monday, then months. A stack goes by its newest PR. */
export function byOpening(sections, now = Date.now()) {
  const today = new Date(now);
  const midnight = (daysAgo) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo).getTime();
  const sinceMonday = (today.getDay() + 6) % 7;
  const stretches = [
    ['today', 'Today', midnight(0)],
    ['yesterday', 'Yesterday', midnight(1)],
    ['this-week', 'This week', midnight(sinceMonday)],
    ['last-week', 'Last week', midnight(sinceMonday + 7)],
  ];
  const found = new Map();
  const groups = sections.flatMap((section) => section.groups).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  for (const group of groups) {
    const opened = new Date(group.openedAt);
    const [year, month] = [opened.getFullYear(), opened.getMonth()];
    const [id, name] = stretches.find(([, , from]) => opened.getTime() >= from) ?? [
      `${year}-${month + 1}`,
      year === today.getFullYear() ? MONTHS[month] : `${MONTHS[month]} ${year}`,
    ];
    if (!found.has(id)) found.set(id, { id: `opened-${id}`, name, groups: [] });
    found.get(id).groups.push(group);
  }
  return [...found.values()];
}

/** A section per person, by name, each in status order; what's gone quiet stays last. A stack goes by its bottom PR. */
export function byPerson(sections) {
  const people = new Map();
  for (const group of sections.filter((section) => section.id !== 'old').flatMap((section) => section.groups)) {
    const { login, name } = group.prs[0].owner ?? group.prs[0].author;
    if (!people.has(login)) people.set(login, { id: `person-${login}`, name, groups: [] });
    people.get(login).groups.push(group);
  }
  // Herdr's own comparison puts every capital before the small letters.
  const order = (section) => section.name.toLowerCase();
  return [...[...people.values()].sort((a, b) => order(a).localeCompare(order(b))), ...sections.filter((section) => section.id === 'old')];
}

/** How many of these judged PRs could be merged now; one already in the queue needs nothing more. */
export const readyIn = (prs) => prs.filter((pr) => pr.state === 'ready' && !pr.queued).length;

/** A stack is starred through any of its PRs, so its star outlives the merge of its bottom one. */
export const isStarred = (prs, stars) => prs.some((pr) => stars.includes(pr.key));

/** The stars once these PRs, a whole stack or a single one, are starred or not. */
export function withStar(stars, prs, isOn) {
  const keys = prs.map((pr) => pr.key);
  const others = stars.filter((one) => !keys.includes(one));
  return isOn ? [...others, ...keys] : others;
}

/** Moves the starred groups out of their sections into one of their own, first. */
export function pinStarred(sections, stars) {
  const groups = sections.flatMap((section) => section.groups).filter((group) => isStarred(group.prs, stars));
  const rest = sections.map((section) => ({ ...section, groups: section.groups.filter((group) => !groups.includes(group)) }));
  return [{ id: 'starred', name: 'Starred', groups }, ...rest].filter((section) => section.groups.length);
}

/** What tells a PR from the others: who it's with, its number, title and branch. */
export const identityOf = (pr) =>
  [pr.author.login, pr.author.name, pr.owner?.login, pr.owner?.name, `${pr.repo}#${pr.number}`, pr.title, pr.branch].join(' ');

/** `feat(agents): do a thing (ABC-12)` as its text and its tickets, so a narrow row spends its width on the text. */
export function splitTitle(pr) {
  const ticket = ticketPattern();
  const tickets = ticket ? [...new Set(`${pr.title} ${pr.branch}`.toUpperCase().match(new RegExp(ticket, 'g')) ?? [])] : [];
  const text = (ticket ? pr.title.replace(new RegExp(`[[(][^\\])]*${ticket}[^\\])]*[\\])]|${ticket}:?`, 'gi'), '') : pr.title)
    .trim()
    .replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '')
    .trim();
  return { text: text || pr.title, tickets };
}

export function age(iso, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}
