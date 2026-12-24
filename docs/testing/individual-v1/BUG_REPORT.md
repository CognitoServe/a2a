# Bugs found in acceptance testing (2026-12-24)

Severity: Critical · High · Medium · Low. Each fixed bug has a regression test and was re-tested on the final build.

| ID | Severity | Area | Status | Regression test |
|---|---|---|---|---|
| BUG-01 | Medium | Usage receiver (security) | Fixed | `personal-usage.test.ts` "usage abuse (SEC-USAGE)" |
| BUG-05 | Medium | Activity analytics and notifications | Fixed | `personal-activity.test.ts`, `notify.test.ts` (BUG-05) |
| BUG-07 | Medium | Dashboard layout | Fixed | `App.test.tsx` (BUG-07) |
| BUG-06 | Low | Activity daily chart | Fixed | `personal-activity.test.ts` (BUG-06) |
| BUG-03 | Low | Usage and activity charts | Fixed | `personal-markdown.test.ts` (BUG-03) |
| BUG-02 | Low | Conversation list | Fixed | `personal-markdown.test.ts` (BUG-02) |
| BUG-04 | Low | Viewer and dashboard console | Fixed | `personal-markdown.test.ts` (BUG-04, viewer) |
| BUG-09 | Low | Server test suite (tests only) | Fixed | the two tests themselves |
| BUG-08 | Low | Markdown tables | Open (feature gap) | — |
| BUG-10 | Low | Server test suite timing | Open | — |

## BUG-01 — Fabricated usage exports could create conversations and evict real history (Medium, fixed)
- **Reproduce:** `evidence/usage-abuse.mjs` posts 40 OTLP batches of 2,000 made-up `api_request` records (50 made-up
  session ids, half dated 2099) to a receiver on a temporary store with a 2 MB cap and one real conversation.
- **Before (716d203):** 49 conversations created from nothing; the real conversation was deleted by the size cap;
  4.46 trillion fabricated output tokens in the report; 937 s of work (`evidence/usage-abuse-before.json`).
- **Root cause:** `addUsage` called `touch()`, which inserts a conversation for any session id; the receiver is
  unauthenticated on 127.0.0.1 (any local process, including other Windows users, can post); future dates kept fake
  conversations "newest", so the size cap removed real ones first.
- **Fix:** usage is stored only for a conversation the hooks already recorded, for the same provider; timestamps more
  than 10 minutes ahead are refused; at most 20,000 usage rows per conversation (what the view reads).
- **After:** 0 conversations created, real one kept, 0 fabricated tokens, 14.6 s (`evidence/usage-abuse-after.json`).
- **Residual risk (documented, not fixed):** a local process that knows a real session id can still add made-up
  token counts to that session (bounded by the cap). Authenticating the exporter (OTLP headers) needs the owner's
  approval to change agent settings; usage export is not enabled yet.

## BUG-05 — "3 tool failures in a row" never counted with real hook order (Medium, fixed)
- **Reproduce:** live session QUOKKAFAIL9 and synthetic data: real hooks send `tool_use_start` before every
  `tool_use_failure`. Activity showed "0 runs of 3+" for three consecutive failures; the notifier never fired.
- **Root cause:** both counters reset on any event other than a failure, including the start of the next tool.
- **Fix:** tool starts and permission requests do not end a run; a successful tool end or any other event does.

## BUG-07 — Dashboard unusable below 960 px (Medium, fixed)
- **Reproduce:** dashboard at 768 × 1024 and 390 × 844: content cut off (scroll width 960 > 768).
- **Root cause:** fixed `min-w-[960px]` root, 240 px sidebar and 26 rem details panel.
- **Fix:** navigation stacks above content below 768 px (scrollable, max 38 % of height); the details panel overlays the
  list below 1024 px. Verified at 4 widths after the image rebuild.

## BUG-06 — Activity daily chart skipped quiet days (Low, fixed)
- Days without events were left out, so bars were evenly spaced and the axis was not time. The report now lists every
  day of the window with zeros.

## BUG-03 — Charts drawn at a fixed 640 units (Low, fixed)
- On wide screens usage and activity charts filled about half the panel, centred. Charts are now drawn at the panel's
  width.

## BUG-02 — Status said twice in the conversation list (Low, fixed)
- "Quiet, no final message" was followed by "Quiet without a final message". The list now shows the badge only; the
  conversation view keeps the explanation.

## BUG-04 — favicon 404 on every page load (Low, fixed)
- Viewer: `/favicon.ico` now answers 204. Dashboard: empty `data:` icon (the server CSP allows `data:` images).

## BUG-09 — Two server tests failed in the full run (Low, tests only, fixed)
- `teams.test.ts` expected migrations 4–10; migration 0011 (added in `976ac54`) was never added to the expectation.
- `main.test.ts` sent a 2 MB body and required a 413; under a loaded full run the server's early refusal reset the
  connection first (ECONNRESET). The test passed 3/3 alone. Both outcomes mean "refused"; the test now accepts either.
- `migrate.test.ts` ran migrations on the request pool (5 s statement timeout); in a loaded run the fifth of five
  concurrent servers timed out waiting for the migration lock. `main.ts` uses the maintenance pool (10 minutes); the
  test now does the same.
- No product code changed for BUG-09. Other failures in parallel runs changed from run to run (timeouts,
  `storage_unavailable`) while only 2.4 GB of 16 GB RAM was free; the suite starts a PostgreSQL cluster per test file.
  The final run used one file at a time.

## BUG-08 — Markdown tables shown as preformatted text (Low, open)
- Agents often answer with tables; the safe Markdown subset has no table support, so they appear as monospace text.
  Readable and safe; adding tables is a feature change, left for approval.

## BUG-10 — Server suite unreliable under memory pressure (Low, open)
- Full runs with 1.2–2.4 GB free RAM failed 1–5 different tests each time: delivery requests classified as timeouts,
  `storage_unavailable`, and `a2a start` reporting that the reporter did not start within its wait (12.5-minute run;
  normally 5). No test failed twice; each passed in another run on the same code.
- Not shown to be a product defect, but one product-adjacent point is open: on a heavily loaded computer `a2a start`
  can report failure while the reporter is merely slow to start. Proposal (not done): measure start-up under load and,
  if needed, lengthen the wait. Needs a quiet machine to confirm.
