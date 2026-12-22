# goal-tracker-2027

A personal 2027 goal tracker: a CLI plus a small local web dashboard. TypeScript on Node 22+, one process, no external services. Dev dependencies are `tsx`, `typescript`, and `@types/node`.

> The code was written by AI sub-agents under an orchestrator during the Night Shift hackathon window.

## Setup

```
npm install
```

Your goals live in `data/goals.json` (git-ignored, so they never get committed). Saved review reflections append to `data/reviews.md` (override with `REVIEWS_FILE`), and backups go into `backups/` (override with `BACKUPS_DIR`) — all git-ignored. Override the goals file path with `GOALS_FILE`. To try it with sample data, set `GOALS_FILE=data/goals.example.json`.

When you add journal entries, the data file seamlessly upgrades from a plain `Goal[]` array to `{ goals, journal }` while staying backward-compatible with existing `Goal[]` files.

## CLI

```
# Numeric and checklist goals
npm run cli -- add --title "Run 1000 km" --area health --target 1000 --unit km --deadline 2027-12-31 [--notes "..."] [--repeat daily|weekly|monthly]
npm run cli -- add --title "Spanish A1 basics" --area learning --kind checklist --items "Greetings;Numbers;Verbs" --deadline 2027-06-30 [--notes "..."] [--repeat daily|weekly|monthly]
npm run cli -- list [--area health] [--status active] [--tag reading] [--all]
npm run cli -- show <goalId>
npm run cli -- done <goalId>

# Organization: tags, search, archive
npm run cli -- tag add <goalId> <tag>
npm run cli -- tag remove <goalId> <tag>
npm run cli -- tag list [goalId]
npm run cli -- search <text> [--all]
npm run cli -- archive <goalId>
npm run cli -- unarchive <goalId>

# Numeric progress logging
npm run cli -- log <goalId> <value> [--note "morning run"] [--date 2027-01-05]

# Checklist items (checking/unchecking appends +1/-1 logs so streaks, heatmap and reviews stay in sync)
npm run cli -- item add <goalId> --title "Travel vocabulary"
npm run cli -- check <goalId> <itemId> [--date 2027-02-15]
npm run cli -- uncheck <goalId> <itemId> [--date 2027-02-15]

# Recurrence
npm run cli -- repeat <goalId> <daily|weekly|monthly|none>

# Journal
npm run cli -- journal add "Felt focused today" [--date 2027-02-15]
npm run cli -- journal list [--week 2027-W07 | --this-week]

# Quarterly milestones and weekly tasks
npm run cli -- milestone add <goalId> --title "250 km" --quarter 2027-Q1
npm run cli -- milestone done <goalId> <milestoneId>
npm run cli -- task add <goalId> --title "Three runs this week" [--week 2027-W07]
npm run cli -- task done <goalId> <taskId>

# Reminders, reviews and stats
npm run cli -- today [--all]
npm run cli -- review weekly [--write]
npm run cli -- review monthly [--write]
npm run cli -- stats [--all]

# Export & data safety
npm run cli -- export --format md|csv [--out file]
npm run cli -- backup
npm run cli -- import <file.json|file.csv>
npm run cli -- doctor
npm run cli -- forecast [--all] [--today 2027-02-15]
```

Areas: `career`, `health`, `learning`, `projects`, `custom`. Goal ids are 8-char hex; any unique prefix works for goal and sub-item ids. `today`, `review`, `stats`, `log`, `check`, `uncheck`, `task add` and `journal` accept `--today YYYY-MM-DD` (or env `TODAY`) for reproducible output.

Archived goals are hidden from `list`, `search`, `today` and `stats` unless `--all` is passed.

`today` prints a one-line `Do now:` suggestion, ranks active goals by urgency, shows streaks and the first 3 unchecked checklist items, lists overdue tasks/milestones plus this week's open tasks and this quarter's open milestones, and lists recurring goals that have no log in the current period.

`review weekly|monthly` summarizes what moved, what slipped (including slipped tasks and milestones), streaks, this week's journal entries (on weekly review), and 5 reflection prompts. Pass `--write` in an interactive terminal to answer the prompts and append dated markdown to `REVIEWS_FILE` (default `data/reviews.md`); non-TTY invocations exit 1 without writing a file.

`backup` writes a timestamped copy into `BACKUPS_DIR` (default `backups/`). `import` merges goals (and journal entries for JSON) by `id`, skipping duplicates and reporting invalid rows. `doctor` validates JSON structure, duplicate ids, required fields, dates/weeks/quarters, and checklist consistency.

## Dashboard

```
npm run dashboard
```

Serves on `http://127.0.0.1:3027` (localhost only; change the port with `PORT`, optional `TODAY=YYYY-MM-DD`). Features:

- Animated SVG Momentum Gauge (0–100), Focus of the Day spotlight, 14-day velocity sparkline, and area progress bars (`GET /api/analytics`)
- Light & Dark theme toggle with smooth transitions and `prefers-reduced-motion` support
- Create new numeric or checklist goals directly in the UI (`POST /api/goals`)
- Mark goals done, archive/unarchive (`POST /api/goal-status`), or delete (`POST /api/goal-delete`)
- Progress bar, pace status badge, projected completion date, streak badge, tags, notes, and milestones row per goal (`POST /api/milestone-done`)
- Area filter pills, tag filter, search box, sort order, and "Archived" toggle
- Recurring-goal status strip (`done`/`due` for current period)
- Interactive checkboxes for checklist goals (`POST /api/check`)
- "This week" panel showing current and overdue tasks with Done buttons (`POST /api/task-done`), inline task creation (`POST /api/task-add`), plus open milestones for the current quarter
- Journal panel with an add form (`POST /api/journal`)
- Overdue goals list
- 2027 year-at-a-glance heatmap
- Quick progress log form (`POST /api/log`) and inline +1 quick-log buttons

## Tests

```
npm test
npm run typecheck
```

All JSON endpoints enforce a 16KB body limit (413) and return structured JSON errors. All user-provided data is rendered with `textContent`.

## Planned

- Visual browser check of the dashboard (layout, heatmap, checklists, journal, and filters).
- Unit tests.
- Interactive PTY test for `review --write`.
- Lint, formatter and CI setup.

## License

MIT
