// Images and videos attached to a PR's texts, drawn where they are written.
import { div, image, svg } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, exec } from 'herdr';
import { openOutside } from './browse.js';
import { colors } from './colors.js';
import { attachmentsIn } from './attachments.js';

const TALLEST = 480;

const script = async (...args) => {
  const result = await exec('node', [`${appHome()}/mods/github/media.mjs`, ...args], { timeout: 180_000 });
  if (result.code !== 0) throw new Error(result.stderr.trim());
  return JSON.parse(result.stdout);
};
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;

export class Media {
  constructor(browse) {
    this.browse = browse;
    // By attachment id: null while it loads, `{ missing }` when GitHub has no image or video by it.
    this.known = new Map();
    this.clips = new Map();
    this.playing = new Set();
  }

  /** Gets what the PR's texts attach, once. */
  load(ref, texts, cx) {
    const ids = [...new Set(texts.flatMap(attachmentsIn))].filter((id) => !this.known.has(id));
    if (!ids.length) return;
    for (const id of ids) this.known.set(id, null);
    cx.spawn(async (cx) => {
      let found = {};
      let failed = null;
      try {
        found = await script('fetch', ref.owner, ref.repo, String(ref.number), ...ids);
      } catch (error) {
        failed = error.message;
      }
      for (const id of ids) this.known.set(id, failed ? { error: failed } : (found[id] ?? { missing: true }));
      cx.notify();
    });
  }

  /** Whether the attachment is drawn, rather than left as the link it was written as. */
  shows(id) {
    return this.known.has(id) && !this.known.get(id)?.missing;
  }

  play(id, cx) {
    if (this.playing.delete(id)) return cx.notify();
    this.playing.add(id);
    cx.notify();
    if (this.clips.get(id)?.path) return;
    this.clips.delete(id);
    cx.spawn(async (cx) => {
      try {
        this.clips.set(id, { path: (await script('clip', id)).clip });
      } catch (error) {
        this.clips.set(id, { error: error.message });
      }
      cx.notify();
    });
  }

  render(key, { id, name, url }) {
    const media = this.known.get(id);
    const note = (value, color = colors.muted) => div().text_size(11).text_color(color).child(value);
    const link = (what, label, run) =>
      div().id(`${what}-${key}`).flex_none().text_size(11).text_color(colors.accent).cursor_pointer().hover((s) => s.text_color(colors.foreground))
        .on_click((_e, cx) => run(cx)).child(label);
    const onGitHub = () => link('media-link', 'Open on GitHub', (cx) => this.browse(url, cx));
    if (!media) return note(`Loading ${name || 'attachment'}…`);
    if (media.error) return h_flex().gap(8).flex_wrap().child(note(`Could not load ${name || 'the attachment'}: ${media.error}`, colors.red)).child(onGitHub());

    const isVideo = media.kind === 'video';
    const clip = this.clips.get(id);
    const isPlaying = isVideo && this.playing.has(id);
    const path = isPlaying && clip?.path ? clip.path : media.still;
    // QuickTime doesn't know WebM; the browser does.
    const open = (cx) => (media.file.endsWith('.webm') ? this.browse(url, cx) : void cx.spawn(() => openOutside(media.file)));
    const picture = image(path);
    const isTall = media.height > media.width;
    // An image as wide as the panel keeps its own height, so its shape comes from a padding, which goes by the width.
    return v_flex()
      .gap(4)
      .child(
        div().id(`media-${key}`).relative().rounded(6).border(1).border_color(colors.border).overflow_hidden().cursor_pointer()
          .tooltip(isVideo ? (isPlaying ? 'Click to stop' : 'Click to play here') : 'Click to open full size')
          .hover((s) => s.border_color(colors.accent))
          .on_click((_e, cx) => (isVideo ? this.play(id, cx) : open(cx)))
          .when(isTall, (el) => el.w((TALLEST * media.width) / media.height).child(picture.w((TALLEST * media.width) / media.height).h(TALLEST)))
          .when(!isTall, (el) => el.w_full().child(div().relative().w_full().h(0).pb(`${(100 * media.height) / media.width}%`).child(picture.absolute().left(0).top(0).size_full())))
          .when(isVideo && !(isPlaying && clip), (el) =>
            el.child(
              h_flex().absolute().left(0).top(0).right(0).bottom(0).items_center().justify_center().child(
                h_flex().size(44).rounded(22).items_center().justify_center().bg(`${colors.background}d9`).child(
                  isPlaying
                    ? svg('mods/github/icons/spinner.svg').size(20).text_color(colors.accent).spin(1200)
                    : svg('mods/github/icons/resume.svg').size(20).text_color(colors.foreground),
                ),
              ),
            ),
          ),
      )
      .child(
        h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(colors.muted).child([name, isVideo && clock(media.seconds)].filter(Boolean).join(' · ')))
          .when(Boolean(isPlaying && clip?.error), (el) => el.child(note('Could not prepare it to play here', colors.red)))
          .when(isVideo, (el) => el.child(link('media-open', 'Open full video', open))),
      );
  }
}
