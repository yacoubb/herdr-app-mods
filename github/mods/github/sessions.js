// Every terminal pane as a session, by terminal address.

/** The label holding a terminal's Claude Code session id, for whatever sets one. */
export const CLAUDE_LABEL = 'claude.session';

const clean = (title) => (title ?? '').replace(/^[^\p{L}\p{N}]+/u, '').trim();

export function sessions(spaces, panes, terminals) {
  const labels = new Map(terminals.map((terminal) => [terminal.address, terminal.labels ?? {}]));
  const tabs = new Map(spaces.flatMap((space) => space.tabs.map((tab) => [tab.id, { tab, space }])));
  const inTab = new Map();
  for (const pane of panes) if (pane.terminal) inTab.set(pane.tab, (inTab.get(pane.tab) ?? 0) + 1);
  const found = new Map();
  for (const pane of panes) {
    const at = pane.terminal && tabs.get(pane.tab);
    if (!at) continue;
    const title = clean(pane.title);
    found.set(pane.terminal, {
      address: pane.terminal,
      cwd: pane.cwd ?? null,
      status: pane.status,
      // Its tab's name, with its own title when the tab holds more than one.
      name: inTab.get(pane.tab) > 1 && title ? `${at.tab.name} · ${title}` : at.tab.name,
      space: at.space,
      claude: labels.get(pane.terminal)?.[CLAUDE_LABEL] ?? null,
    });
  }
  return found;
}
