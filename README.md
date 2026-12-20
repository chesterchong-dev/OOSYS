# Shipdeck

A project management web app for software teams. No build step, no backend, no dependencies: open `index.html` in a browser, or serve the folder (`python3 -m http.server`).

## Features

- **Dashboard**: sprint progress headline, key figures, burndown chart, status breakdown, open points per person, velocity history, recent activity, urgent issues.
- **Board**: Kanban for the active sprint (To do / In progress / In review / Done) with drag and drop, assignee and type filters.
- **Backlog**: plan sprints by dragging issues between sprints and the backlog; quick-add, create/edit/start/complete sprints (open work rolls into the next sprint or the backlog).
- **Issues**: sortable, filterable table of every issue (status, type, priority, assignee).
- **Roadmap**: epics on a month timeline with progress from child issues.
- **Team**: members, workload and what each person has in progress.
- **Issue detail**: stories, bugs, tasks and epics with priority, points, sprint, epic, labels, dates, description, comments and change history.
- Multiple projects with their own issue keys (e.g. `ORB-12`), undo (`Ctrl+Z`), shortcuts (`C` create, `/` search, `Esc` close), light and dark themes, JSON backup and restore.

## Data

Everything is stored in the browser's `localStorage` (key `shipdeck.v1`). Use **Settings → Back up and restore** to copy/import JSON. The app opens with sample data; **Start empty** clears it.

## Structure

```
index.html       page shell
css/styles.css   styles (light + dark)
js/store.js      data model, persistence, undo, mutations, sample data
js/app.js        views, modals, drag and drop, routing (#dashboard, #board, ...)
```
