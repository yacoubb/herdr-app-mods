// Where the panel sits: a tab of a side panel, docked on its own, in a pane or as an overlay, in any layout.
import { layout, panes, run, window } from 'herdr';

const MOD = 'github';

/** The panel's block and all it sits in, outermost first; null when the layout doesn't hold it. */
function pathTo(node) {
  if (node?.content?.mod === MOD) return [node];
  for (const child of node?.children ?? []) {
    const path = pathTo(child);
    if (path) return [node, ...path];
  }
  return null;
}
const isBehind = (node, i, path) => node.type === 'stack' && node.active !== path[i + 1]?.id;

/** Whether it can be seen. Outside the layout it is only there while open. */
export function panelShown() {
  if (!window()?.visible) return false;
  const path = pathTo(layout());
  return !path || !path.some((node, i) => node.hidden || isBehind(node, i, path));
}

export function showPanel() {
  const path = pathTo(layout());
  if (!path) {
    if (!panes().some((pane) => pane.mod === MOD)) run('mod.open', { name: MOD });
    return;
  }
  path.forEach((node, i) => {
    if (isBehind(node, i, path)) run('layout.select', { stack: node.id, child: path[i + 1].id });
  });
  for (const node of path) if (node.hidden) run('layout.show', { id: node.id });
}
