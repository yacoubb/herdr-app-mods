// One PR in full, from one GraphQL call.
import { CONTEXT, checksOf, ciOf, progressOf, verdictOf } from './checks.js';
import { PERSON, beginRead, graphql, person, slim, stacksOf, stampOf } from './lists.js';

const COMMENT = `id body url createdAt author { ${PERSON} }`;
const CHECK = `${CONTEXT}
  ... on CheckRun { isRequired(pullRequestNumber: $number) } ... on StatusContext { isRequired(pullRequestNumber: $number) }`;
const SIBLING = `id number title url state isDraft reviewDecision baseRefName headRefName headRefOid repository { nameWithOwner }
  statusCheckRollup { state } latestReviews(first: 10) { nodes { state } }`;
const QUERY = `query($owner: String!, $repo: String!, $number: Int!) { viewer { login }
  repository(owner: $owner, name: $repo) { viewerDefaultMergeMethod pullRequest(number: $number) {
    id mergeQueue { id } number title body url state isDraft isInMergeQueue createdAt updatedAt additions deletions changedFiles
    mergeable mergeStateStatus reviewDecision baseRefName headRefName headRefOid
    stack { number entries(first: 50) { nodes { pullRequest { ${SIBLING} } } } }
    repository { nameWithOwner } assignees(first: 1) { nodes { login name } }
    author { ${PERSON} ... on User { pullRequests(states: OPEN, first: 50, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${SIBLING} } } } }
    labels(first: 10) { nodes { name color } }
    viewerLatestReview { state commit { oid } } viewerLatestReviewRequest { id }
    reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login name } ... on Team { slug } } } }
    latestReviews(first: 20) { nodes { state author { ${PERSON} } commit { oid } } }
    reviews(last: 60) { nodes { id state body url submittedAt author { ${PERSON} } } }
    comments(last: 60) { nodes { ${COMMENT} } }
    reviewThreads(last: 100) { nodes { id isResolved isOutdated path line originalLine comments(first: 50) { nodes { ${COMMENT} } } } }
    files(first: 100) { nodes { path additions deletions } }
    statusCheckRollup { state contexts(first: 100) { totalCount nodes { ${CHECK} } } latest: contexts(last: 100) { nodes { ${CHECK} } } }
  } } }`;

const comment = (node) => ({
  id: node.id,
  by: person(node.author),
  bot: node.author?.__typename === 'Bot',
  body: node.body ?? '',
  url: node.url,
  at: node.submittedAt ?? node.createdAt,
});

const sibling = (pr) => ({
  id: pr.id,
  key: `${pr.repository.nameWithOwner}/${pr.number}`,
  repo: pr.repository.nameWithOwner.split('/')[1],
  number: pr.number,
  title: pr.title,
  url: pr.url,
  state: pr.state,
  draft: pr.isDraft,
  base: pr.baseRefName,
  branch: pr.headRefName,
  head: pr.headRefOid,
  ci: ciOf(pr.statusCheckRollup?.state),
  decision: pr.reviewDecision,
  reviews: pr.latestReviews.nodes,
});

/** The PRs of its stack, bottom first, merged ones too; without a GitHub stack, its author's open PRs chained by branch. */
function siblingsOf(pr, key) {
  if (pr.stack) return pr.stack.entries.nodes.map((entry) => entry.pullRequest).filter(Boolean).map(sibling);
  const chain = stacksOf((pr.author?.pullRequests?.nodes ?? []).map(sibling)).find((prs) => prs.some((one) => one.key === key));
  return chain?.length > 1 ? chain : [];
}

export async function fetchPullRequest(exec, ref) {
  const readAt = beginRead();
  const data = await graphql(exec, QUERY, [`owner=${ref.owner}`, `repo=${ref.repo}`], [`number=${ref.number}`]);
  const pr = data.repository.pullRequest;
  const rollup = pr.statusCheckRollup;
  const checks = checksOf([...(rollup?.contexts.nodes ?? []), ...(rollup?.latest?.nodes ?? [])]);
  const threads = pr.reviewThreads.nodes
    .filter((thread) => thread.comments.nodes.length)
    .map((thread) => {
      const comments = thread.comments.nodes.map(comment);
      return {
        id: thread.id,
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
        path: thread.path,
        line: thread.line ?? thread.originalLine,
        comments,
        by: comments[0].by,
        last: comments.at(-1).by,
      };
    });
  const open = threads.filter((thread) => !thread.resolved);
  const ci = verdictOf(checks, rollup?.state);
  const reviews = pr.latestReviews.nodes.map((r) => ({ state: r.state, by: person(r.author), onHead: r.commit?.oid === pr.headRefOid }));
  return {
    me: data.viewer.login,
    id: pr.id,
    key: ref.key,
    hasQueue: Boolean(pr.mergeQueue),
    mergeMethod: data.repository.viewerDefaultMergeMethod,
    stack: pr.stack?.number ?? null,
    siblings: siblingsOf(pr, ref.key),
    number: pr.number,
    title: pr.title,
    body: pr.body ?? '',
    url: pr.url,
    state: pr.state,
    draft: pr.isDraft,
    queued: pr.isInMergeQueue,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    conflict: pr.mergeable === 'CONFLICTING',
    merge: pr.mergeStateStatus,
    decision: pr.reviewDecision,
    base: pr.baseRefName,
    branch: pr.headRefName,
    head: pr.headRefOid,
    author: person(pr.author),
    labels: pr.labels.nodes,
    requests: pr.reviewRequests.nodes.map((node) => person(node.requestedReviewer)),
    requested: Boolean(pr.viewerLatestReviewRequest),
    reviews,
    mine: pr.viewerLatestReview && { state: pr.viewerLatestReview.state, onHead: pr.viewerLatestReview.commit?.oid === pr.headRefOid },
    ci,
    checks,
    moreChecks: Math.max(0, (rollup?.contexts.totalCount ?? 0) - 200),
    allThreads: threads,
    threads: open,
    // A review with no text only carries inline comments, which are shown as threads.
    talk: [
      ...pr.reviews.nodes.filter((r) => r.body || !['COMMENTED', 'PENDING'].includes(r.state)).map((r) => ({ ...comment(r), verdict: r.state })),
      ...pr.comments.nodes.map(comment),
    ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')),
    files: pr.files.nodes,
    // What the lists show of it.
    summary: slim({ ...pr, stamp: stampOf(pr), threads: open.map(({ by, last }) => ({ by, last })), progress: { ci, jobs: progressOf(checks) } }),
    readAt,
    fetchedAt: Date.now(),
  };
}
