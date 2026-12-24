// The panel's colours: the theme's own, under names that say what they look like. config.json can set any.
import { theme } from 'herdr';
import { config } from './config.js';

const mix = (a, b) => `#${[1, 3, 5].map((at) => Math.round((parseInt(a.slice(at, at + 2), 16) + parseInt(b.slice(at, at + 2), 16)) / 2).toString(16).padStart(2, '0')).join('')}`;

export const colors = {};

/** Follows the theme; called at the start of every draw. */
export function readColors() {
  const t = theme();
  Object.assign(
    colors,
    {
      background: t.background,
      raised: t.raised,
      foreground: t.foreground,
      muted: t.muted,
      border: t.border,
      accent: t.accent,
      green: t.ansi2,
      red: t.ansi1,
      yellow: t.ansi3,
      orange: mix(t.ansi1, t.ansi3),
      cyan: t.ansi6,
      pink: t.ansi5,
    },
    config.colors,
  );
}

/** A table made of `colors`, right after they change too. */
export const themed = (make) => new Proxy({}, { get: (_target, name) => make()[name], ownKeys: () => Reflect.ownKeys(make()), getOwnPropertyDescriptor: (_target, name) => ({ value: make()[name], enumerable: true, configurable: true }) });

/** What a label's tone looks like: good news, bad news, my move, in progress, in the merge queue, background. */
export const TONES = themed(() => ({ good: colors.green, bad: colors.red, act: colors.orange, wait: colors.yellow, queue: colors.orange, muted: colors.muted }));
