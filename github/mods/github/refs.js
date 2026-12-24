import { config, defaultRepo } from './config.js';

/** A PR, or a stack: GitHub numbers both in one sequence, so a reference needn't say which it is. */
export function parseReference(value) {
  const text = String(value ?? '').trim();
  const url = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull|stack)\/([1-9]\d*)(?=$|[/?#])/i.exec(text);
  const shorthand = /^(?:([\w.-]+)\/)?([\w.-]+)#([1-9]\d*)$/.exec(text);
  const bare = /^#?([1-9]\d*)$/.exec(text);
  const command = /^([\w.-]+)\/([\w.-]+)\/([1-9]\d*)$/.exec(text);
  const match = url ?? command;
  const owner = match?.[1] ?? shorthand?.[1] ?? defaultRepo()?.owner;
  const repo = match?.[2] ?? shorthand?.[2] ?? (shorthand ? undefined : defaultRepo()?.repo);
  const number = match?.[3] ?? shorthand?.[3] ?? bare?.[1];
  if (
    !number ||
    !owner ||
    !repo ||
    !Number.isSafeInteger(Number(number)) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  )
    return null;
  return {
    owner,
    repo,
    number,
    key: `${owner}/${repo}/${number}`,
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
  };
}

/** `repo#12`, or `#12` in the default repo. */
export const shortRef = ({ owner, repo, number }) => (`${owner}/${repo}` === config.defaultRepo ? `#${number}` : `${repo}#${number}`);
