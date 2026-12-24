// A PR's CI, from the check runs GitHub keeps for its head commit.
export const CONTEXT = `__typename
  ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { databaseId workflow { name } } } }
  ... on StatusContext { context state targetUrl createdAt }`;

const CHECK_STATE = {
  SUCCESS: 'passed',
  NEUTRAL: 'skipped',
  SKIPPED: 'skipped',
  STALE: 'skipped',
  FAILURE: 'failed',
  ERROR: 'failed',
  TIMED_OUT: 'failed',
  STARTUP_FAILURE: 'failed',
  ACTION_REQUIRED: 'failed',
  CANCELLED: 'cancelled',
};
const ORDER = ['failed', 'cancelled', 'running', 'passed', 'skipped'];

/**
 * Checks, failures first. GitHub keeps what an earlier run of a workflow left on the same commit, cancelled or failed:
 * only the newest run of each check counts, and nothing of an earlier run while a newer one is still going.
 */
export function checksOf(nodes) {
  const all = nodes.map((node) => ({
    name: node.name ?? node.context,
    workflow: node.checkSuite?.workflowRun?.workflow?.name ?? '',
    run: node.checkSuite?.workflowRun?.databaseId ?? 0,
    state: CHECK_STATE[node.conclusion || node.state] ?? 'running',
    required: Boolean(node.isRequired),
    url: node.detailsUrl ?? node.targetUrl,
    at: node.startedAt ?? node.createdAt ?? '',
    seconds: node.startedAt && node.completedAt ? Math.max(0, (Date.parse(node.completedAt) - Date.parse(node.startedAt)) / 1000) : null,
  }));
  const latest = new Map();
  for (const check of all) latest.set(check.workflow, Math.max(latest.get(check.workflow) ?? 0, check.run));
  const going = new Set(all.filter((check) => check.state === 'running' && check.run === latest.get(check.workflow)).map((check) => check.workflow));
  const newest = new Map();
  for (const check of all) {
    if (going.has(check.workflow) && check.run < latest.get(check.workflow)) continue;
    const id = `${check.workflow}/${check.name}`;
    const known = newest.get(id);
    // A run still queued has no start time, and is newer than any that has one.
    if (!known || check.run > known.run || (check.run === known.run && (!check.at || (known.at && check.at >= known.at)))) newest.set(id, check);
  }
  return [...newest.values()].sort(
    (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || Number(b.required) - Number(a.required) || a.name.localeCompare(b.name),
  );
}

export const ciOf = (state) => (!state ? 'none' : state === 'SUCCESS' ? 'passed' : /FAILURE|ERROR/.test(state) ? 'failed' : 'running');

/** The one word for all of them. GitHub's own `state` counts superseded runs, so it only decides when no check does. */
export function verdictOf(checks, state) {
  const has = (which) => checks.some((check) => check.state === which);
  if (has('failed')) return 'failed';
  if (has('running')) return 'running';
  if (has('cancelled')) return 'failed';
  return has('passed') ? 'passed' : ciOf(state);
}

/** `affected / audit` as `audit`: the part that tells one job from another. */
export const jobName = (name) => name.split(' / ').at(-1);

/** What a list row shows: how far a run has got, and the jobs that failed. Skipped jobs aren't progress. */
export function progressOf(checks) {
  const of = (state) => checks.filter((check) => check.state === state);
  const running = of('running');
  const bad = of('failed').length ? of('failed') : running.length ? [] : of('cancelled');
  const total = checks.length - of('skipped').length;
  return {
    total,
    done: total - running.length,
    running: running.map((check) => jobName(check.name)),
    failed: bad.map((check) => ({ name: jobName(check.name) + (check.state === 'cancelled' ? ' cancelled' : ''), url: check.url })),
  };
}
