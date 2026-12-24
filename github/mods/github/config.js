// What differs between setups. Written by hand in config.json beside this file, every field optional; see README.md.
export const DEFAULTS = {
  // "owner/repo": what a bare #123 means, and whose owner `repo#123` takes.
  defaultRepo: null,
  // "owner/repo@branch": shows the Merge queue tab.
  mergeQueue: null,
  // Project keys of tickets, as in ABC-123: shown on their own instead of inside titles.
  tickets: [],
  // Branches many stacks build on, as "develop" or "feature/*": a PR from one is not the bottom of them all.
  trunks: [],
  // "merge", "squash" or "rebase"; what the repo offers first when left out.
  mergeMethod: null,
  // Typed into a new tab's shell. `{id}` is the session's.
  resume: { claude: 'claude --resume {id}', codex: 'codex resume {id}' },
  // { command, folders, hint }: shows Start code review. `{urls}` are the PRs'; folders are by "owner/repo", "owner/*" or "*".
  review: null,
  // Any of colors.js by name, over the theme's.
  colors: {},
};

export const config = { ...DEFAULTS };

/** Takes config.json's text; null when there is none. */
export function configure(text) {
  let own = {};
  try {
    own = JSON.parse(text ?? '{}');
  } catch (error) {
    throw new Error(`mods/github/config.json isn't valid JSON: ${error.message}`);
  } finally {
    Object.assign(config, DEFAULTS, own, { resume: { ...DEFAULTS.resume, ...own.resume } });
  }
}

export const defaultRepo = () => {
  const [, owner, repo] = /^([\w.-]+)\/([\w.-]+)$/.exec(config.defaultRepo ?? '') ?? [];
  return repo ? { owner, repo } : null;
};

export const queueRepo = () => {
  const [, owner, repo, branch] = /^([\w.-]+)\/([\w.-]+)@(.+)$/.exec(config.mergeQueue ?? '') ?? [];
  return repo ? { owner, repo, branch } : null;
};

const matches = (pattern, value) => (pattern.endsWith('*') ? value.startsWith(pattern.slice(0, -1)) : value === pattern);
export const isTrunk = (branch) => config.trunks.some((pattern) => matches(pattern, branch));

/** Where a review of this repo starts: the most specific folder named for it, or none. */
export function reviewFolder(repo, home) {
  const folders = config.review?.folders ?? {};
  const [best] = Object.keys(folders).filter((pattern) => matches(pattern, repo)).sort((a, b) => b.length - a.length);
  return best && folders[best].replace(/^~(?=\/|$)/, home);
}

/** Matches the tickets in a text; null when no project is configured. */
export const ticketPattern = () => (config.tickets.length ? `\\b(?:${config.tickets.join('|')})-\\d+` : null);

/** What the search bars take, in words. */
export const howToRefer = () => (config.defaultRepo ? `a number (${config.defaultRepo.split('/')[1]}), repo#number` : 'owner/repo#number');
