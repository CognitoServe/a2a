# Time on the Activity page (D-091, EXP-4.76)

Checked on 2026-12-29. The pictures show invented history only.

| What | How | Result |
|---|---|---|
| Right for every minute | `reporter/test/time-report.test.ts`: 60 invented sessions against a second calculation, minute by minute | equal |
| Right for real event times | `node real-times.mjs`: read-only, types and times, prints only equal or different | 10 of 10 equal |
| Speed | `node perf.mjs 100000`: 100,000 events, 400 sessions, 50 gaps | all time 1.6 s; nothing held up for longer than 0.12 s |
| The page | headless browser: periods, filters, a click on a model and on a slow turn, 400 pixels wide | no page errors |
| The two safeguards (D-092, EXP-4.77) | `node safeguards.mjs <empty folder>` with a real test build and an invented history | refused 3 of 3 times without its own folders; notice, reason and gap shown |
| The installed page (0.2.10) | `node installed.mjs`: its answers against the database, yes or no only | 5 of 5 equal |

Not checked: the installed window by eye, because it shows private titles. The limits of 30 and 5 minutes are chosen, not measured.
