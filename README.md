# goal-tracker-2027

A personal 2027 goal tracker: a CLI plus a small local web dashboard. TypeScript on Node 22+, one process, no external services. Only dev dependencies are `tsx` and `typescript`.

> The code was written by AI sub-agents under an orchestrator during the Night Shift hackathon window.

## Setup

```
npm install
```

Your goals live in `data/goals.json` (git-ignored, so they never get committed). Override the path with the `GOALS_FILE` env var. Saved review reflections append to `data/reviews.md` (also git-ignored; override with `REVIEWS_FILE`). To try it with sample data, set `GOALS_FILE=data/goals.example.json`.

## CLI

```
# Numeric and checklist goals
npm run cli -- add --title "Run 1000 km" --area health --target 1000 --unit km --deadline 2027-12-31
npm run cli -- add --title "Spanish A1 basics" --area learning --kind checklist --items "Greetings;Numbers;Verbs" --deadline 2027-06-30
npm run cli -- list [--area health] [--status active]
npm run cli -- show <goalId>
npm run cli -- done <goalId>

# Numeric progress logging
npm run cli -- log <goalId> 5 --note "morning run" [--date 2027-01-05]

# Checklist items (checking/unchecking appends +1/-1 logs so streaks, heatmap and reviews stay in sync)
npm run cli -- item add <goalId> --title "Travel vocabulary"
npm run cli -- check <goalId> <itemId> [--date 2027-02-15]
npm run cli -- uncheck <goalId> <itemId> [--date 2027-02-15]

# Quarterly milestones and weekly tasks
npm run cli -- milestone add <goalId> --title "250 km" --quarter 2027-Q1
npm run cli -- milestone done <goalId> <milestoneId>
npm run cli -- task add <goalId> --title "Three runs this week" [--week 2027-W07]
npm run cli -- task done <goalId> <taskId>

# Reminders, reviews and stats
npm run cli -- today
npm run cli -- review weekly [--write]
npm run cli -- review monthly [--write]
npm run cli -- stats

# Export
npm run cli -- export --format md|csv [--out file]
```

Areas: `career`, `health`, `learning`, `projects`, `custom`. Goal ids are 8-char hex; any unique prefix works for goal and sub-item ids. `today`, `review`, `stats`, `log`, `check`, `uncheck` and `task add` accept `--today YYYY-MM-DD` (or env `TODAY`) for reproducible output.

`today` prints a one-line `Do now:` suggestion, ranks active goals by urgency, shows streaks and the first 3 unchecked checklist items, and lists overdue tasks/milestones plus this week's open tasks and this quarter's open milestones.

`review weekly|monthly` summarizes what moved, what slipped (including slipped tasks and milestones), streaks, and 5 reflection prompts. Pass `--write` in an interactive terminal to answer the prompts and append dated markdown to `REVIEWS_FILE` (default `data/reviews.md`); non-TTY invocations exit 1 without writing a file.

## Dashboard

```
npm run dashboard
```

Serves on `http://127.0.0.1:3027` (localhost only; change the port with `PORT`, optional `TODAY=YYYY-MM-DD`). Features:

- Progress bar and milestones row per goal
- Interactive checkboxes for checklist goals (`POST /api/check`)
- "This week" panel showing current and overdue tasks with Done buttons (`POST /api/task-done`), plus open milestones for the current quarter
- Overdue goals list
- 2027 year-at-a-glance heatmap
- Log form restricted to active numeric goals (`POST /api/log`)

All JSON endpoints enforce a 16KB body limit (413) and return structured JSON errors. All user-provided data is rendered with `textContent`.

## Planned

- Add `@types/node` (needs approval) so `tsc --noEmit` can type-check.
- Visual browser check of the dashboard (layout, heatmap, checklists, and forms).
- Unit tests.
- Interactive PTY test for `review --write`.
- Lint, formatter and CI setup.

## License

MIT
