# herdr-app-mods

Mods for the [Herdr app](https://herdr.dev), shared the herdr.dev way: one folder per mod, each holding `RECIPE.md` (the brief to build it from scratch), `preview.png`, and `mods/<name>/` (the build).

| Mod | What it is |
|---|---|
| [github](github/) | Your pull requests in a side panel: stacks, CI, reviews, the merge queue, and the Claude Code and Codex sessions working on each. Approve and merge from it. Settings: [README](github/mods/github/README.md). |
| [wayfinder](wayfinder/) | A live graph of a [wayfinder](https://github.com/mattpocock/skills) map stored as Markdown notes: the frontier, blocked and resolved tickets, which sessions are working on what, and which ones are waiting on you. Start a ticket in a new Claude Code tab with one click. |

![Wayfinder](wayfinder/preview.png)

## Install wayfinder

Ask your agent, in a session that can drive Herdr:

> Add the wayfinder mod from https://github.com/yacoubb/herdr-app-mods/tree/main/wayfinder to my Herdr app.

The agent follows Herdr's own procedure for "Layouts and mods other people made" (`herdr-app --skill`, or `~/.config/herdr-app/AGENTS.md`):

1. Read `wayfinder/RECIPE.md` and every file under `wayfinder/mods/wayfinder/` before writing anything.
   This mod runs programs (`rg`, `dot`, `sh`, `open`, and `claude` when you press Start) and reads files outside its folder (your notes).
2. Copy `wayfinder/mods/wayfinder/` to `~/.config/herdr-app/mods/wayfinder/`; leave `RECIPE.md` and `preview.png` out.
   If `mods/wayfinder` already exists, rename the new folder and its `mods/wayfinder/` asset paths.
3. Fit it to the setup: set `ROOT` at the top of `data.js` to the folder that holds your maps (default `~/obsidian/Projects`).
4. Run `herdr-app check ~/.config/herdr-app/mods/wayfinder`.

By hand:

```sh
git clone https://github.com/yacoubb/herdr-app-mods.git /tmp/herdr-app-mods
cp -R /tmp/herdr-app-mods/wayfinder/mods/wayfinder ~/.config/herdr-app/mods/
$EDITOR ~/.config/herdr-app/mods/wayfinder/data.js   # set ROOT
herdr-app check ~/.config/herdr-app/mods/wayfinder
```

The first time Herdr sees the folder it docks the map on the right, 368px wide.
After that your layouts decide where it shows.

### Requirements

- `rg` (ripgrep) and Graphviz `dot`: `brew install ripgrep graphviz`.
- Claude Code with a `/wayfinder` skill that takes `[[map]] [[ticket]]` and writes the claim, for the Start button.
- macOS and Obsidian, for "Open in Obsidian" (`open obsidian://open?path=…`).

### Notes it reads

A map is any note under `ROOT` whose frontmatter has `wayfinder: map` and `status: active`.
Its tickets are the notes in a `tickets/` folder next to it:

```yaml
---
wayfinder: grilling          # research | prototype | grilling | task
status: open                 # open | claimed | resolved | out-of-scope
n: 3                         # the ticket's number on the map
blocked_by:
  - "[[User preference model]]"   # other tickets, by note name
claimed_by: ""               # the claiming session's Herdr tab name, bare or "<space> / <tab>"
resolved:                    # date, once resolved
---

## Question

Which events go out at once, and which wait for a daily digest?

## Answer

(written on resolution)
```

The mod only reads these notes.
Claiming, resolving and adding tickets is the `/wayfinder` skill's job.

## Install github

Ask your agent:

> Add the github mod from https://github.com/yacoubb/herdr-app-mods/tree/main/github to my Herdr app, with the optional hook that shows which Claude Code session is on which PR.

The hook isn't a file here: `github/RECIPE.md` tells your agent how to build it.
Leave that part out if you only want the panel.

By hand:

```sh
git clone https://github.com/yacoubb/herdr-app-mods.git /tmp/herdr-app-mods
herdr-app do layout.clone '{"name":"main","as":"mine"}'   # only if you still use Herdr's own layout
cp -R /tmp/herdr-app-mods/github/mods/github ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/github
```

Herdr docks a new mod only into a layout of your own, so clone the shipped one before copying the mod in.
It then appears on the right, 480px wide, and opens the PR links you Cmd/Ctrl-click in terminals.

It needs `gh`, signed in, and `node`.
`brew install ffmpeg` shows images and videos attached to PRs, and `gh extension install github/gh-stack` lets it merge stacks.

## Updating this repo (maintainer)

The live copy in `~/.config/herdr-app/mods/wayfinder` is where the mod is edited and tested (hot reload).
To publish, copy it here and refresh `RECIPE.md` and `preview.png` if what you see changed:

```sh
rsync -a --delete --exclude .cache --exclude '*.d.ts' --exclude jsconfig.json \
  ~/.config/herdr-app/mods/wayfinder/ wayfinder/mods/wayfinder/
```

The github mod is the same, without its settings:

```sh
rsync -a --delete --exclude '*.d.ts' --exclude jsconfig.json --exclude config.json --exclude README.md --exclude .gitignore \
  ~/.config/herdr-app/mods/github/ github/mods/github/
```
