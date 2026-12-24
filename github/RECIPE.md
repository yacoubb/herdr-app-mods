# GitHub

A side panel with your pull requests: the ones you opened, the ones waiting for your review, the merge queue, and any single PR in full.
Stacked PRs are grouped, each PR says what it needs next, and the Claude Code and Codex sessions working on it are one click away.
You can approve and merge from it.

![GitHub](preview.png)

## What you see

Docked on the right, 480px wide on first install.

- **Tab row:** Me, Reviews, Merge queue (only when one is set) and PR. The first three carry a count; on the right are the grouping and Refresh.
- **Search bar:** in Me and Reviews it filters by anything shown, as you type; Enter on a PR number or link opens it.
- **Me:** sections Starred, Needs you, Ready to merge and Waiting on review. By date: Today, Yesterday, This week, Last week, then months.
- **Reviews:** Starred, To review, New since your review, and the rest. It can also group by person or date.
- **A PR's row:** a 7px CI dot (green passed, red failed, yellow running), the title, its age, then star, copy link and refresh. Under it: `repo#number`, tickets, what it needs in the colour of its urgency, a progress bar while CI runs, and the names of failing jobs.
- **A stack:** a bordered card with a darker header (repo, number of PRs, what they need) that folds; its PRs are listed bottom first.
- **Ready to merge:** a green border, a green tint and a "Ready to merge" pill. In the merge queue the same is orange, with a spinner. A stack looks so when all of it does.
- **Session chips:** the session's name with a dot in its status colour. Closed sessions are grey with a ▷.
- **Merge queue:** one card per PR in merging order: its position, state, CI progress and time left.
- **PR:** state and branches, a status card, then foldable Stack, Description, Checks, Comments and Files. Attached images show in place.

Colours are the theme's: `ansi2` good, `ansi1` bad, `ansi3` in progress, halfway between `ansi1` and `ansi3` for your move and the queue, `ansi6` and `ansi5` for people.

## How it behaves

- **Agent status** on a chip: working green and pulsing, blocked orange ("waiting for you"), done cyan, idle muted.
- **Clicks:** a row opens the PR tab, Cmd/Ctrl-click opens GitHub. A chip goes to its session's tab, or opens a peek when it has none; a closed one resumes in a new tab. A failing job opens its log.
- **Links:** Cmd/Ctrl-click on a GitHub PR link in any terminal opens it here, and shows the panel if it is hidden. A stack's link scrolls Me or Reviews to that stack.
- **Refreshing**, only while the panel can be seen: the lists every 2 minutes, running CI every 20 seconds, the open PR every minute, the queue every 20 seconds.
- **Approve and Merge** take two clicks. An approval covers only the commit on screen, and a merge is refused when newer commits exist. A stack merges up to and including the PR shown.
- **Offline or refused:** what was last read stays, with the error above it.

## Built from

- `main.js` the panel; `list-view.js`, `queue.js`, `detail-view.js` its tabs; `lists.js`, `data.js`, `checks.js` read GitHub; `store.js` keeps one summary per PR for every tab.
- `place.js` finds the panel in the layout, so it works docked, as one tab of a side panel, in a pane or as an overlay.
- `config.js` reads `config.json`; `mods/github/README.md` lists the settings.
- `herdr`: `layout`, `theme`, `window`, `panes`, `spaces`, `terminals`, `shared`, `exec`, `readTextFile`, `watchFolder`; the commands `layout.select`, `layout.show`, `mod.open`, `tab.new`. `mod.json` declares the link handler.
- Programs:
  - `gh`, signed in: everything from GitHub. It reads PRs, and writes only when you press Approve or Merge.
  - `node`: finding sessions, and attachments.
  - `ffmpeg` (optional): images and videos attached to PRs.
  - The `github/gh-stack` extension (optional): merging a stack.
  - `hc` and `herdr-app`: opening tabs and typing the resume or review command.
- Files read outside its folder: `~/.claude/projects`, `~/.claude/pr-sessions` and `~/.codex/sessions`, for the sessions' names, folders and branches.
- Files written: `data/github`, `data/github-shared` and `data/github-media` in Herdr's folder. Attachments are deleted after 30 days.

## Optional: show which Claude Code session is on which PR

Without this, an open session shows on a PR only while its terminal is on the PR's branch, and closed Claude Code sessions don't show.
With it, a session shows on every PR it opened, pushed to, edited, reviewed or commented on, and can be resumed from there once closed.

When you install the mod, offer this to the person.
If they want it, write the hooks yourself: one small script, added to `~/.claude/settings.json` next to the hooks already there.

1. **`SessionStart`:** when `$HC_TERMINAL_ID` is set, run `hc label $HC_TERMINAL_ID claude.session=<session_id>`.
   It must run on resume and clear too, since the id changes.
2. **`PostToolUse`** for `Bash`, and for the GitHub MCP server's writing tools if the person has one: work out from the tool's input and output which PRs the call changed, and merge them into `~/.claude/pr-sessions/<session_id>.json`.
   The format is in `mods/github/README.md`, "Which sessions show on a PR"; times are in milliseconds.

| The call | Record |
|---|---|
| `gh pr create` | `created`, for the PR link it prints |
| `gh stack submit`, `push` or `sync` | `created` or `pushed`, for each PR link it prints |
| `git push` | the branch, under `branches`, from the `-> branch` lines it prints; never the main branch |
| `gh pr edit`, `ready`, `merge`, `close`, `reopen` | `updated` |
| `gh pr comment` | `commented` |
| `gh pr review` | `reviewed` |
| `gh api` writing to `repos/<owner>/<repo>/pulls/<n>/…` or `issues/<n>/…` | `reviewed` for `reviews`, `commented` for `comments`, else `updated` |

- Commands that only read (`gh pr view`, `list`, `diff`, `checks`) record nothing: looking at a PR isn't working on it.
- With no PR number in the command, use the branch checked out where it ran; with no `--repo` or link, that folder's `origin`. A leading `cd <folder> &&` changes that folder.
- Ignore what is inside quotes and here-documents: a PR body can mention `gh pr merge 12`.
- Keep one file per session and write it whole (a temporary file, then a rename): the panel watches the folder.
- The hook never blocks or fails a tool call: on any error it exits 0.

Done when a session that runs `gh pr create` appears as a chip on the new PR within a few seconds, and clicking the chip goes to its tab.

## Watch out

- Herdr docks a new mod, and adds its link handler, only in a personal layout: on a shipped one nothing appears. Clone the layout first (`layout.clone`), then add the mod.
- A mod can't wait for a file while it loads: `config.json` is read in `init`, and the panel is made after it.
- GitHub keeps every run of a check: only the newest run of each counts, or an old cancelled one shows as failed.
- Two reads of a PR can finish in the wrong order. Each keeps the time it began, and the one begun last wins.
- Codex doesn't say which session a terminal runs: it is taken to be the last one used in that folder.
- The files name their own folder (`mods/github/…`): change those if you rename it.

## Done when

- `herdr-app check` passes, and Me lists your open PRs with nothing set up but `gh`.
- A stack shows as one card, and folding it keeps its state after a restart.
- Cmd/Ctrl-click on a PR link in a terminal opens it in the panel, hidden or not.
- Hiding the panel stops its calls to GitHub.
- With `config.json` broken, the panel says so and still works.
