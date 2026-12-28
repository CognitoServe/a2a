# Block 5: token usage, validated (2026-12-28/29)

**Afterwards:** installed as 0.2.9 on 2026-12-29 (end of EXP-4.75). The text below is from before that.

**Verdict: PASS**, with one limit no change in A2A can remove (Claude Code's last report can be lost). Marks: **[V]** verified here, **[A]** assumption.
Tested: the build with the new page (`a63f70a`). **The owner's installed A2A is still 0.2.8 with the older page** [V], so the page itself was tested in
separate folders with invented data, and its calculation read-only on the installed history. This is a self-test, not an independent audit.

## Accuracy (`live.mjs`, `compare.mjs` → `compare.txt`)

Ten runs of the three agents at the same time, invented prompts, through the installed hooks and receiver: tool use, second turns, two models in one
session, a subagent, high effort. Compared with what each program prints about itself.

| Agent | Sessions | Result [V] |
|---|---|---|
| Codex | 2 (3 runs) | input, cached, cache creation, output, reasoning equal |
| Antigravity CLI | 2 (3 runs) | new input, cached, output, thinking equal |
| Claude Code | 2 (4 runs) | 7 of 8 requests equal, with cost; **one request never arrived** (below) |
| Claude Code again (`repeat-claude.mjs`) | 3 (12 runs, two models in turn) | 12 of 12 requests stored, tokens equal |

- By hand, from the list prices: Codex 4,272 new, 65,650 cached, 110 output = $0.016209; Antigravity 29,890, 46,268, 332 = $0.050795. Both as on the page. Cache hit = cached ÷ input.
- Whole history: requests, tokens, and the sums by agent, model, day, session and project equal a separate SQL sum; so do 38 combinations of period, agent and local day.
- Estimates are never a charge, and the page says so. Unknown stays unknown: Claude Code's reasoning tokens, Antigravity's cache creation, models without a price.
- **Antigravity's app** shows no token numbers of its own, so nothing can be compared; its records are sound (thinking within output, no repeats, right conversation).
  It also names a model `gemini-4-hydrogen-tiered-high`. Whether that has the price of `gemini-4-hydrogen` is not documented, so it has no estimate and the page shows "+".

**The missing request.** Claude Code waits about 2 s for its last export when it exits. `slow-receiver.mjs`: with a receiver held up for 0 or 1 s the usage arrives, for
3 or 6 s it is lost [V]. The computer was overloaded at that moment, so this is the likely cause [A]. A2A cannot see such a loss. Telling Claude Code to wait longer would delay
the agent, so it is not done. The older page could hold A2A up for that long by itself; the new one does not.

## Security and privacy (`security.mjs` → `security.txt`: 52 of 52)

A real reporter in its own folder. No, wrong, shortened or misplaced secret, a web page, another host name: refused. Broken JSON, deep nesting, 3 MB, impossible numbers, SQL and
markup as names, records for other times or sessions: nothing counted wrongly. A flood is slowed down; hooks keep working; no conversation is removed. A stand-in for the team server received
events and heartbeats with eight fields, none about usage. Every file opened by hooks and reporter was recorded: the transcript named in each hook was never opened.
The secret is not in command output, the viewer or its answers; on the installed A2A its file has one access rule, the owner's.
**Remaining:** a program running as the owner can read the secret in the agents' settings and add false numbers (accepted, D-083).

## Speed (`perf.mjs` → `perf.txt`; `page.mjs` → `page.txt`)

16 logical processors. Load 18 to 54 % by other programs. Median, repeated.

| | 1,000 | 10,000 | 100,000 records |
|---|---|---|---|
| Report, 30 days | 0.1 s | 0.07 to 0.17 s | 0.8 to 1.1 s |
| Filters | 23 to 52 ms | 24 to 98 ms | 0.3 to 1.0 s |
| Longest pause of the reporter: 0.2.8 | 0.07 s | 0.2 s | **2.8 to 5.7 s** |
| Longest pause of the reporter: new | 0.07 s | 0.08 s | **0.1 s** |
| Hook, idle → during reports: 0.2.8 | 509 → 631 ms | 358 → 732 ms | 162 → **3,497 ms** |
| Hook, idle → during reports: new | 374 → 439 ms | 153 → 198 ms | 157 → 183 ms, 219 → 317 ms |
| Processor time per report, new | 0.1 s | 0.2 s | 1.0 to 1.2 s |
| Highest memory, new | 84 MB | 108 MB | 112 MB (0.2.8: 65) |

Three agents reporting at once during this: 120 of 120 records stored, every time. On the page a filter is drawn after 0.2 to 0.4 s with 100,000 records (1 to 1.5 s in a busier run).
Runs above 75 % load were thrown away: there even an idle hook took 1.3 s, and pauses of up to 4 s appeared that did not come back at normal load.

## Suites and upgrade

- Reporter 790 of 791 passed, 0 failed, 1 skipped (real registry; passed on GitHub). Server 445 of 445. Dashboard 108 of 108.
- `upgrade.mjs` → `upgrade.txt`: 12 of 12. A history made by 0.2.8, opened by the new build, killed while writing, opened by 0.2.8 again: every row kept, nothing twice. The installer
  was not rebuilt; nothing was installed.
- `installed.mjs` → `installed.txt`: the installed A2A answers, its database is sound, and the report equals the database.
- **GitHub (`d00b523`):** the secret scan stopped at an invented marker, on the list since `a63f70a`; that job's other steps then did not run. All of them pass here (0 leaks in 106 commits). The reporter
  test of 60 clients at once gave each 5 s and GitHub needed 5.3 s; it now waits 20 s and checks the same things. Whether GitHub is green is known only after a push.

Pictures (invented data): `usage-100000-records.png`, `usage-filtered.png`, and `../usage-dashboard/`.
