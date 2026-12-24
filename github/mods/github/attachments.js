// Finds the files attached in GitHub markdown.
const URL = String.raw`https://github\.com/(?:user-attachments/assets|[\w.-]+/[\w.-]+/assets/\d+)/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})`;
// As an image or link, as an HTML tag, or bare.
const EMBED = new RegExp(String.raw`!?\[([^\]]*)\]\(${URL}[^)]*\)|<(?:img|video)\b[^>]*?${URL}[^>]*>(?:\s*</video>)?|<?${URL}>?`, 'g');

const readEmbed = ([written, name, a, b, c]) => {
  const id = a ?? b ?? c;
  return { id, name: name ?? /\balt="([^"]*)"/.exec(written)?.[1] ?? '', url: `https://github.com/user-attachments/assets/${id}` };
};

export const attachmentsIn = (source) => [...source.matchAll(EMBED)].map((match) => readEmbed(match).id);

/** The text as runs of markdown (strings) and attachments (`{ id, name, url }`), those of a table after it. `shows(id)` says which to take out. */
export function splitAttachments(source, shows) {
  const parts = [];
  let lines = [];
  let ofTable = [];
  let inCode = false;
  const flush = (...attachments) => {
    if (lines.join('').trim()) parts.push(lines.join('\n').trim());
    lines = [];
    parts.push(...attachments);
  };
  for (const line of source.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    const isRow = /^\s*\|/.test(line);
    if (!isRow && ofTable.length) flush(...ofTable.splice(0));
    const found = [];
    const rest = inCode
      ? line
      : line.replace(EMBED, (...match) => {
          const embed = readEmbed(match);
          if (!shows(embed.id)) return match[0];
          found.push(embed);
          return isRow ? embed.name || 'below' : '';
        });
    if (!found.length || isRow || /[^\s>*+-]/.test(rest)) lines.push(rest);
    if (isRow) ofTable.push(...found);
    else if (found.length) flush(...found);
  }
  flush(...ofTable);
  return parts;
}
