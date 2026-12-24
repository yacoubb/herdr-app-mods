# Settings

The panel works with no settings.
To change something, write `config.json` in this folder with only the fields you need, then restart Herdr or save any file of the mod.

| Field | Without it | Example |
|---|---|---|
| `defaultRepo` | A PR is typed as `owner/repo#123` or a link. | `"acme/web"`: `123` and `#123` open its PRs, and `api#123` means `acme/api`. |
| `mergeQueue` | No Merge queue tab. | `"acme/web@main"` |
| `tickets` | Titles show as written. | `["ABC", "OPS"]`: `ABC-123` moves out of the title, onto the line below. |
| `trunks` | Any PR whose branch others build on is the bottom of their stack. | `["develop", "feature/*"]`: PRs from these branches aren't. |
| `mergeMethod` | The repo's own default for you. | `"squash"`, `"merge"` or `"rebase"` |
| `resume` | `claude --resume {id}` and `codex resume {id}` | `{ "claude": "my-claude --resume {id}" }` |
| `review` | No Start code review button. | See below. |
| `colors` | Your Herdr theme's. | `{ "green": "#50fa7b" }`; the names are in `colors.js`. |

`review` adds a button to PRs waiting for your review.
It opens a tab in the background and types `command` into its shell:

```json
{
  "review": {
    "command": "claude \"/code-review {urls}\"",
    "folders": { "acme/web": "~/code/web", "acme/*": "~/code" },
    "hint": "Runs /code-review. It posts the review as you."
  }
}
```

`{urls}` are the PRs' links, `folders` says where the tab starts (the closest match wins), and `hint` is the button's tooltip.

## Which sessions show on a PR

A Claude Code or Codex session shows on a PR when its terminal is on the PR's branch, and a closed Codex session when it started there.

Claude Code sessions can also say what they did, whatever branch they are on.
For that, a hook (your agent can build it from the mod's `RECIPE.md`, "Optional: show which Claude Code session is on which PR") writes `~/.claude/pr-sessions/<session id>.json` and labels the terminal with `hc label $HC_TERMINAL_ID claude.session=<session id>`:

```json
{
  "pulls": { "acme/web/123": { "created": 1767225600000, "pushed": 1767229200000 } },
  "branches": { "acme/web:my-branch": 1767229200000 }
}
```

The roles are `created`, `pushed`, `updated`, `commented` and `reviewed`, each with the time it last happened.
With these files, closed Claude Code sessions can be resumed from the panel too.

## In a terminal

`cli.mjs` prints the lists as text, for agents, and can star, group and refresh:

```sh
ln -s ~/.config/herdr-app/mods/github/cli.mjs ~/.local/bin/gh-panel
gh-panel help
```
