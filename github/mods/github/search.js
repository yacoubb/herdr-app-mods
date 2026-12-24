// Narrows the Me and Reviews tabs to the PRs that hold every word typed, in anything the tab shows of them.
import { SECTIONS, identityOf } from './lists.js';
import { parseReference } from './refs.js';

const CI = { passed: 'CI passed', failed: 'CI failed', running: 'CI running', none: 'no CI' };

export const wordsOf = (query) => query.toLowerCase().split(/\s+/).filter(Boolean);

/** `pr` as judged for the tab, `sessions` the names on its chips. */
function textOf(tab, pr, sessions) {
  const state = SECTIONS[tab].find(([id]) => id === pr.state)?.[1];
  return [
    identityOf(pr),
    CI[pr.ci],
    state,
    ...(pr.jobs?.failed ?? []).map((job) => job.name),
    ...pr.labels.map((label) => label.text),
    ...[...pr.requests, ...pr.reviews.map((review) => review.by)].flatMap((who) => [who.login, who.name]),
    ...sessions,
  ]
    .join('\n')
    .toLowerCase();
}

function isLinked(pr, link) {
  const ref = parseReference(link);
  const [repo, number] = [`${ref?.owner}/${ref?.repo}/`.toLowerCase(), Number(ref?.number)];
  return pr.key.toLowerCase().startsWith(repo) && [pr.number, pr.stack].includes(number);
}

/** The sections with only the groups that match, each naming the PRs that do in `found`. */
export function searchSections(tab, sections, words, sessionsOn) {
  if (!words.length) return sections;
  const links = words.filter((word) => word.startsWith('https://'));
  const rest = words.filter((word) => !links.includes(word));
  const isFound = (pr) => {
    if (!links.every((link) => isLinked(pr, link))) return false;
    const text = textOf(tab, pr, sessionsOn(pr));
    return rest.every((word) => text.includes(word));
  };
  return sections
    .map((section) => ({ ...section, groups: section.groups.map((group) => ({ ...group, found: group.prs.filter(isFound) })).filter((group) => group.found.length) }))
    .filter((section) => section.groups.length);
}
