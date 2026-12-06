# Claude Code Wrapped

Your year with Claude Code, as a tap-through story: top prompts, your most-sent
message, Claude's favourite reply, tool usage, your coding clock, how often you
hit Esc, the token bill, streaks, and a final persona card.

Stats come from your real local transcripts (`~/.claude/projects`). Everything
runs on your machine; nothing is uploaded.

## Use it

```sh
node scripts/collect.mjs        # writes my-wrapped.html
open my-wrapped.html            # or double-click it
```

Options:

| Flag | Meaning |
| --- | --- |
| `--year <yyyy>` | Year to wrap (default: current year) |
| `--all` | Ignore the year filter |
| `--dir <path>` | Transcript directory (default: `~/.claude/projects`, honours `CLAUDE_CONFIG_DIR`) |
| `--out <file>` | Output HTML (default: `my-wrapped.html`) |
| `--json <file>` | Also write the raw stats as JSON |

Needs Node 18+. No dependencies.

Opening `index.html` directly shows the story with made-up demo data.

Controls: tap or → for next, tap the left edge or ← for back, press and hold to pause.

## Privacy

`my-wrapped.html` contains your short repeated prompts (48 characters or fewer)
and the folder name of your most-used project. It is git-ignored; look it over
before sharing.

## Notes

- Claude Code prunes old transcripts (30 days by default, `cleanupPeriodDays` in
  settings), so the "year" only covers what is still on disk.
- Hours and days use the timezone of the machine running the collector.

## Tests

```sh
node --test
```
