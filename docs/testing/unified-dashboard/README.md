# One dashboard in one window (D-094, EXP-4.79)

Everything here uses invented data in folders of its own.

| File | What it does |
|---|---|
| `demo.mjs` | An invented working day, shown in a browser: `node demo.mjs`, after `npm run build` in `reporter/` |
| `installed.mjs` | Installs the test build, sets it up, opens every page and checks live changes, switches, limits and recovery |
| `reopen.mjs` | The window opens while the dashboard's address changes, or right after the reporter was ended by force |
| `screenshots/` | The ten pages, the start page while monitoring is stopped, and the setup, from `installed.mjs` |

`installed.mjs` and `reopen.mjs` need the test installer (`node scripts/build-test.mjs --installer` in `desktop/`). Token usage arriving
live is checked only when port 8797 is free, because a running A2A holds it.
