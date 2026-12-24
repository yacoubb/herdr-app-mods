// Merging the PR shown: a button that says what will land where, and a second click that does it.
import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { exec } from 'herdr';
import { action, note } from './approve.js';
import { colors } from './colors.js';
import { config } from './config.js';
import { graphql, judgeMine, splitTitle } from './lists.js';

const MERGE = `mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) { pullRequest { state } } }`;
const ENQUEUE = `mutation($id: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { mergeQueueEntry { state } } }`;
const HEADS = `query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
  stack { entries(first: 50) { nodes { pullRequest { number state headRefOid } } } } } } }`;
const HOW = { MERGE: 'With a merge commit', SQUASH: 'Squashed into one commit', REBASE: 'Rebased, without a merge commit' };
const methodOf = (pr) => config.mergeMethod?.toUpperCase() ?? pr.mergeMethod ?? 'MERGE';
const REFUSED = ['DIRTY', 'BEHIND', 'BLOCKED', 'DRAFT'];

/**
 * What merging this PR would land, `{ prs, base, above }`, bottom first: a stack merges up to and including the PR.
 * `{ after }` when a PR below isn't ready; null when it isn't mine or isn't ready itself.
 */
export function mergePlan(pr, stack) {
  if (pr.state !== 'OPEN' || pr.queued || pr.author.login !== pr.me || REFUSED.includes(pr.merge)) return null;
  if (judgeMine(pr, pr.me).state !== 'ready') return null;
  const open = stack.filter((one) => (one.state ?? 'OPEN') === 'OPEN');
  const at = open.findIndex((one) => one.key === pr.key);
  if (!pr.stack) {
    // Only GitHub's own stacks merge together; a PR on another's branch would merge into that branch.
    const below = open.find((one) => one.branch === pr.base);
    return below ? { after: below } : { prs: [pr], base: pr.base, above: [] };
  }
  if (at < 0) return null;
  const isReady = (one) => Boolean(one.threads) && !one.queued && judgeMine(one, pr.me).state === 'ready';
  const waiting = open.slice(0, at).find((one) => !isReady(one));
  if (waiting) return { after: waiting };
  return { prs: [...open.slice(0, at), pr], base: open[0].base, above: open.slice(at + 1) };
}

async function mergeStack(pr, plan) {
  const [owner, repo] = pr.key.split('/');
  // The stack command takes no expected commits, so what is about to land is compared with what was shown.
  const data = await graphql(exec, HEADS, [`owner=${owner}`, `repo=${repo}`], [`number=${pr.number}`]);
  const now = (data.repository.pullRequest.stack?.entries.nodes ?? []).map((entry) => entry.pullRequest).filter((one) => one?.state === 'OPEN');
  const landing = now.slice(0, now.findIndex((one) => one.number === pr.number) + 1);
  const print = (list) => list.join();
  if (print(landing.map((one) => `${one.number}@${one.headRefOid}`)) !== print(plan.prs.map((one) => `${one.number}@${one.head}`)))
    throw new Error('The stack changed since you opened this. Cancel, refresh and look again.');
  const result = await exec('env', [`GH_REPO=${owner}/${repo}`, 'gh', 'stack', 'merge', String(pr.number), `--${methodOf(pr).toLowerCase()}`, '--yes'], { timeout: 300_000 });
  if (result.code !== 0) throw new Error((result.stderr || result.stdout || 'GitHub refused the merge').trim());
}

export class Merge {
  /** `onMerged(key, cx)` runs once GitHub has answered, whatever it said. */
  constructor(onMerged) {
    this.onMerged = onMerged;
    this.close();
  }

  close() {
    this.plan = null;
    this.sending = false;
    this.error = null;
  }

  send(pr, cx) {
    if (this.sending || !this.plan) return;
    const { plan } = this;
    this.sending = true;
    this.error = null;
    cx.spawn(async (cx) => {
      let error = null;
      try {
        if (pr.stack) await mergeStack(pr, plan);
        else await graphql(exec, pr.hasQueue ? ENQUEUE : MERGE, [`id=${pr.id}`, `head=${plan.prs[0].head}`, ...(pr.hasQueue ? [] : [`method=${methodOf(pr)}`])]);
      } catch (failure) {
        error = failure.message;
      }
      // Another PR may be on screen by now.
      if (this.plan === plan) {
        if (error) {
          this.error = error;
          this.sending = false;
        } else this.close();
      }
      this.onMerged(pr.key, cx);
      cx.notify();
    });
    cx.notify();
  }

  button(pr, plan) {
    return action('merge', plan.prs.length > 1 ? `Merge ${plan.prs.length} PRs` : 'Merge', colors.green, (cx) => {
      // What gets merged is what is on screen now, not what is pushed while deciding.
      this.plan = plan;
      cx.notify();
    });
  }

  box(pr) {
    const { prs, base, above } = this.plan;
    const what = prs.length > 1 ? `these ${prs.length} PRs` : `#${pr.number}`;
    const numbers = (list) => list.map((one) => `#${one.number}`).join(', ');
    const verb = pr.hasQueue ? 'Add to queue' : 'Merge';
    return v_flex()
      .id('merge-box')
      .p(10)
      .gap(8)
      .rounded(8)
      .border(1)
      .border_color(`${colors.green}99`)
      .child(
        div().text_size(12.5).font_semibold()
          .child(pr.hasQueue ? `Add ${what} to the merge queue for ${base}?` : `Merge ${what} into ${base} now?`),
      )
      .when(prs.length > 1, (el) => el.children(prs.map((one) => note(`#${one.number}  ${splitTitle(one).text}`, colors.foreground))))
      .when(above.length > 0, (el) => el.child(note(`${numbers(above)} above ${above.length === 1 ? 'stays' : 'stay'} open.`, colors.muted)))
      .when(Boolean(this.error), (el) => el.child(note(this.error, colors.red)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(note(pr.hasQueue ? 'Lands once the queue’s checks pass' : HOW[methodOf(pr)], colors.muted))
          .child(div().flex_1())
          .when(!this.sending, (el) =>
            el.child(
              action('merge-cancel', 'Cancel', colors.muted, (cx) => {
                this.close();
                cx.notify();
              }),
            ),
          )
          .child(action('merge-send', this.sending ? 'Merging…' : verb, colors.green, (cx) => this.send(pr, cx))),
      );
  }
}
