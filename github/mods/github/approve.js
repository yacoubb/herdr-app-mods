// Approving the PR shown: a button that opens a comment box, and a second click that sends it.
import { div } from 'gpui-kit';
import { h_flex, v_flex, Textarea, TextareaState } from 'gpui-base';
import { exec } from 'herdr';
import { colors } from './colors.js';

/** GitHub takes no approval from a PR's author, and a second one of the same commit says nothing new. */
export const canApprove = (pr) => pr.state === 'OPEN' && pr.author.login !== pr.me && !(pr.mine?.state === 'APPROVED' && pr.mine.onHead);

export class Approval {
  /** `onApproved(key, cx)` runs once GitHub has it. */
  constructor(onApproved) {
    this.onApproved = onApproved;
    this.comment = TextareaState.new({ placeholder: 'Comment (optional)', rows: 3 });
    this.close();
  }

  close() {
    this.head = null;
    this.sending = false;
    this.error = null;
    this.comment.set_value('');
  }

  open(pr, cx) {
    // What gets approved is the commit on screen now, not one pushed while the comment is written.
    this.head = pr.head;
    this.comment.focus();
    cx.notify();
  }

  send(pr, cx) {
    if (this.sending || !this.head) return;
    const { head } = this;
    const [owner, repo, number] = pr.key.split('/');
    const body = this.comment.value().trim();
    this.sending = true;
    this.error = null;
    cx.spawn(async (cx) => {
      let error = null;
      try {
        const args = ['api', '-X', 'POST', `repos/${owner}/${repo}/pulls/${number}/reviews`, '-f', 'event=APPROVE', '-f', `commit_id=${head}`];
        const result = await exec('gh', [...args, ...(body ? ['-f', `body=${body}`] : [])], { timeout: 30_000 });
        if (result.code !== 0) error = (result.stderr || result.stdout || 'GitHub refused the approval').trim();
      } catch (failure) {
        error = failure.message;
      }
      // Another PR may be on screen by now; its box is its own.
      if (this.head === head) {
        if (error) {
          this.error = error;
          this.sending = false;
        } else this.close();
      }
      if (!error) this.onApproved(pr.key, cx);
      cx.notify();
    });
    cx.notify();
  }

  button(pr) {
    return action('approve', 'Approve', colors.green, (cx) => this.open(pr, cx));
  }

  box(pr) {
    return v_flex()
      .id('approve-box')
      .p(10)
      .gap(8)
      .rounded(8)
      .border(1)
      .border_color(`${colors.green}99`)
      .on_key_down((event, cx) => {
        if (event.key === 'escape') {
          this.close();
          cx.notify();
        } else if (event.key === 'enter' && (event.modifiers?.platform || event.modifiers?.control)) this.send(pr, cx);
        else return;
        cx.stop_propagation();
      })
      .child(
        div().rounded(6).border(1).border_color(colors.border).bg(colors.background).p(4)
          .child(Textarea.new(this.comment).w_full().text_size(12.5).text_color(colors.foreground)),
      )
      .when(pr.head !== this.head, (el) =>
        el.child(note('New commits arrived since you opened this box. Approving covers the ones before them; cancel to look again.', colors.orange)),
      )
      .when(Boolean(this.error), (el) => el.child(note(this.error, colors.red)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(note(`Approves ${this.head.slice(0, 7)}`, colors.muted))
          .child(div().flex_1())
          .child(
            action('approve-cancel', 'Cancel', colors.muted, (cx) => {
              this.close();
              cx.notify();
            }),
          )
          .child(action('approve-send', this.sending ? 'Approving…' : 'Approve', colors.green, (cx) => this.send(pr, cx))),
      );
  }
}

export const note = (value, color) => div().text_size(11).text_color(color).child(value);
export const action = (id, name, color, run) =>
  div()
    .id(id)
    .flex_none()
    .px(10)
    .py(3)
    .rounded(5)
    .bg(`${color}26`)
    .text_size(12)
    .font_semibold()
    .text_color(color)
    .cursor_pointer()
    .hover((style) => style.bg(`${color}4d`))
    .on_click((_event, cx) => run(cx))
    .child(name);
