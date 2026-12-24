// Who works on a PR, from what sessions recorded doing: pure, shared by the panel and `gh-panel`.

/** What a session did to a PR: how strongly that ties it to the PR, and the words for it. */
export const DID = {
  created: [4, 'opened'],
  pushed: [3, 'pushed to'],
  here: [3, 'is on the branch of'],
  updated: [2, 'edited'],
  wrote: [2, 'worked on the branch of'],
  reviewed: [1, 'reviewed'],
  commented: [1, 'commented on'],
  reviewing: [1, 'was started to review'],
};
// A closed session is worth offering only when it did real work on the PR.
const CLOSED_FROM = 2;

const isBetter = (role, at, than) => !than || DID[role][0] > DID[than.did][0] || (DID[role][0] === DID[than.did][0] && at > than.at);

/** What the closed sessions did, by `owner/repo/number` and `owner/repo:branch`: there are hundreds, too many to search on every draw. */
export function closedWork(index) {
  const byKey = new Map();
  for (const found of index) {
    const session = { ...found, name: found.title, where: found.tool === 'codex' ? 'Codex' : 'Claude', address: found.id, isClosed: true };
    const add = (key, did, at) => {
      if (DID[did]?.[0] < CLOSED_FROM) return;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ session, did, at });
    };
    for (const [key, roles] of Object.entries(found.record?.pulls ?? {})) for (const [did, at] of Object.entries(roles)) add(key, did, at);
    for (const [key, at] of Object.entries(found.record?.branches ?? {})) add(key, 'pushed', at);
    if (found.branch) add(`${found.repo}:${found.branch}`, 'wrote', found.at);
  }
  return byKey;
}

/** The sessions behind these PRs, open ones before closed ones, the one most likely working on them first: `{ session, did, at, pr }`. */
export function workOn(prs, open, records, closed, live) {
  const best = new Map();
  const add = (session, did, at, pr) => {
    if (DID[did] && isBetter(did, at, best.get(session.address))) best.set(session.address, { session, did, at, pr });
  };
  for (const pr of prs) {
    const repo = pr.key.slice(0, pr.key.lastIndexOf('/'));
    const branch = `${repo}:${pr.branch}`;
    // A stack's number is recorded like a PR's: GitHub counts both in one sequence.
    const keys = pr.stack ? [pr.key, `${repo}/${pr.stack}`] : [pr.key];
    for (const session of open) {
      const record = records.get(session.claude);
      if (session.reviews?.[pr.key]) add(session, 'reviewing', session.reviews[pr.key], pr);
      for (const key of keys) for (const did in record?.pulls?.[key]) add(session, did, record.pulls[key][did], pr);
      if (record?.branches?.[branch]) add(session, 'pushed', record.branches[branch], pr);
      const isThere = session.repo ? session.repo === repo : session.cwd?.includes(`/${repo.split('/')[1]}`);
      if (session.branch === pr.branch && isThere) add(session, 'here', Date.now(), pr);
    }
    for (const key of [...keys, branch]) for (const { session, did, at } of closed.get(key) ?? []) if (!live.has(session.id)) add(session, did, at, pr);
  }
  const isClosed = (one) => Number(Boolean(one.session.isClosed));
  return [...best.values()].sort((a, b) => isClosed(a) - isClosed(b) || DID[b.did][0] - DID[a.did][0] || b.at - a.at);
}
