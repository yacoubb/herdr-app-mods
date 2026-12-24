import { setShared } from 'herdr';
import { showPanel } from './place.js';
import { parseReference } from './refs.js';

export function handleLink({ link }) {
  if (link.kind !== 'url') return 'pass';
  const ref = parseReference(link.url);
  if (!ref) return 'pass';
  setShared('github.open', { key: ref.key, at: Date.now() });
  showPanel();
  return 'handled';
}
