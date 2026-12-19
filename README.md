# goal-tracker-2027

A personal 2027 goal tracker: a CLI plus a small local web dashboard. TypeScript on Node 22+, one process, no external services. Only dev dependencies are `tsx` and `typescript`.

> The code was written by AI sub-agents under an orchestrator during the Night Shift hackathon window.

## Setup

```
npm install
```

Your goals live in `data/goals.json` (git-ignored, so they never get committed). Override the path with the `GOALS_FILE` env var. To try it with sample data, set `GOALS_FILE=data/goals.example.json`.

## CLI

```
npm run cli -- add --title "Run 1000 km" --area health --target 1000 --unit km --deadline 2027-12-31
npm run cli -- list [--area health] [--status active]
npm run cli -- log <goalId> 5 --note "morning run" [--date 2027-01-05]
npm run cli -- done <goalId>
npm run cli -- export --format md|csv [--out file]
npm run cli -- today
npm run cli -- review weekly
npm run cli -- review monthly
npm run cli -- stats
```

Areas: `career`, `health`, `learning`, `projects`, `custom`. Goal ids are 8-char hex; any unique prefix works. `today`, `review` and `stats` accept `--today YYYY-MM-DD` (or env `TODAY`) for reproducible output.

## Dashboard

```
npm run dashboard
```

Serves on `http://127.0.0.1:3027` (localhost only; change the port with `PORT`). It shows progress per goal, overdue goals, a 2027 heatmap, and a log form.

## Planned

- Add `@types/node` so `tsc` can type-check.
- Check the dashboard in a browser (layout, heatmap and log form are untested visually) and test the 400 and 413 error paths.
- Unit tests.
- CLI commands to add milestones and tasks (today they only exist in the data file).
- Lint, formatter and CI setup.

## License

MIT
