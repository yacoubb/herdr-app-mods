import { exec, window } from 'herdr';

const OPENERS = { windows: ['rundll32', 'url.dll,FileProtocolHandler'], linux: ['xdg-open'] };

/** Opens a link or a file with the system's own program for it. */
export async function openOutside(target) {
  const [command, ...args] = OPENERS[window()?.platform] ?? ['open'];
  const result = await exec(command, [...args, target]);
  if (result.code !== 0) throw new Error(result.stderr || 'Could not open it outside Herdr');
}
