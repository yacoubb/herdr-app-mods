// What both the panel and gh-panel change: stars, grouping, and lists gh-panel read from GitHub.
// They are files the panel watches, so a change made while the panel is closed counts too.
import { appHome, exec, readTextFile, watchFolder, writeTextFile } from 'herdr';

const TRIES = 3;
const parse = (text) => {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
};

export class Shared {
  /** `prefs` holds until the file is read; `onPrefs` and `onList(tab, list)` take what the files say. */
  constructor(prefs, { onPrefs, onList }) {
    this.prefs = prefs;
    this.onPrefs = onPrefs;
    this.onList = onList;
    this.folder = `${appHome()}/data/github-shared`;
    this.unsaved = 0;
    this.saving = Promise.resolve();
  }

  start(cx) {
    cx.spawn(async (cx) => {
      await exec('mkdir', ['-p', this.folder]).catch(() => {});
      for (;;) {
        try {
          // Watching starts before reading, so a change made in between isn't missed.
          const change = watchFolder(this.folder);
          await this.read(cx);
          await change;
        } catch {
          await cx.sleep(30_000);
        }
      }
    });
  }

  async read(cx) {
    const [prefs, me, reviews] = await Promise.all(['prefs', 'me', 'reviews'].map(async (name) => parse(await readTextFile(`${this.folder}/${name}.json`))));
    // The file is behind a click that is still being written.
    if (prefs && !this.unsaved) this.show(prefs);
    if (me) this.onList('me', me);
    if (reviews) this.onList('reviews', reviews);
    cx.notify();
  }

  show(prefs) {
    this.prefs = { ...this.prefs, ...prefs };
    this.onPrefs(this.prefs);
  }

  /** Shows `change(prefs)` at once and writes it; it may run again, on what gh-panel wrote meanwhile. */
  update(change, cx) {
    const before = this.prefs;
    this.show(change(before));
    this.unsaved++;
    this.saving = this.saving.then(() => this.write(change, before)).finally(() => this.unsaved--);
    cx.spawn(async (cx) => {
      // A change that couldn't be written is taken back by reading the file again.
      await this.saving.catch(() => {});
      await this.read(cx);
    });
    cx.notify();
  }

  async write(change, before) {
    const path = `${this.folder}/prefs.json`;
    for (let tries = 1; ; tries++) {
      const text = await readTextFile(path);
      try {
        return await writeTextFile(path, JSON.stringify(change(parse(text) ?? before)), text);
      } catch (error) {
        if (tries === TRIES) throw error;
      }
    }
  }
}
