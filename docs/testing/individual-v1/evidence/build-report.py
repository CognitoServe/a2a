"""Builds the illustrated acceptance report (HTML, then PDF with headless Edge) from the Markdown reports, the
synthetic screenshots, redacted crops of the real dashboard and the JSON evidence.

Usage: python build-report.py <out.html>   (then print it to PDF; see the end of this file)
"""
import base64
import io
import json
import re
import sys
from pathlib import Path

import markdown
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent  # docs/testing/individual-v1
REPO = ROOT.parent.parent.parent
SHOTS = ROOT / 'screenshots'
PRIVATE = SHOTS / 'private'
EVIDENCE = ROOT / 'evidence'


def img(path_or_image, width=1500, quality=84):
    im = path_or_image if isinstance(path_or_image, Image.Image) else Image.open(path_or_image)
    im = im.convert('RGB')
    if im.width > width:
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=quality, optimize=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()


def redacted(name, crop, boxes):
    """A real-deployment capture cropped to the layout and with the login name covered."""
    im = Image.open(PRIVATE / name).convert('RGB').crop(crop)
    d = ImageDraw.Draw(im)
    for box in boxes:
        d.rectangle(box, fill=(70, 70, 78))
        d.text((box[0] + 3, box[1] + 3), 'redacted', fill=(220, 220, 220))
    return im


def md(path):
    text = Path(path).read_text(encoding='utf8')
    html = markdown.markdown(text, extensions=['tables', 'fenced_code', 'sane_lists'])
    # Status pills in tables.
    for word, cls in (('PASS', 'pass'), ('FIXED', 'fixed'), ('BLOCKED', 'blocked'), ('FAIL', 'fail'), ('N/A', 'na')):
        html = re.sub(rf'<td>{re.escape(word)}((?: [^<]*)?)</td>', rf'<td><span class="pill {cls}">{word}</span>\1</td>', html)
    return html


def figure(src, num, title, test, expected, actual, status, note=''):
    pill = f'<span class="pill {status.lower()}">{status}</span>'
    return f'''<figure><img src="{src}" alt="{title}"><figcaption><b>Figure {num}. {title}</b>
<table class="cap"><tr><th>Test</th><td>{test}</td><th>Status</th><td>{pill}</td></tr>
<tr><th>Expected</th><td colspan="3">{expected}</td></tr><tr><th>Actual</th><td colspan="3">{actual}</td></tr></table>
{f'<p class="note">{note}</p>' if note else ''}</figcaption></figure>'''


def pair(left, right, num, title, test, expected, actual, status, labels=('Before', 'After'), note=''):
    pill = f'<span class="pill {status.lower()}">{status}</span>'
    return f'''<figure><div class="pair"><div><div class="lbl">{labels[0]}</div><img src="{left}"></div>
<div><div class="lbl">{labels[1]}</div><img src="{right}"></div></div><figcaption><b>Figure {num}. {title}</b>
<table class="cap"><tr><th>Test</th><td>{test}</td><th>Status</th><td>{pill}</td></tr>
<tr><th>Expected</th><td colspan="3">{expected}</td></tr><tr><th>Actual</th><td colspan="3">{actual}</td></tr></table>
{f'<p class="note">{note}</p>' if note else ''}</figcaption></figure>'''


def code(obj):
    text = obj if isinstance(obj, str) else json.dumps(obj, indent=1)
    return '<pre>' + text.replace('&', '&amp;').replace('<', '&lt;') + '</pre>'


# ------------------------------------------------------------------ evidence
before = json.loads((EVIDENCE / 'usage-abuse-before.json').read_text(encoding='utf8'))
after = json.loads((EVIDENCE / 'usage-abuse-after.json').read_text(encoding='utf8'))
probe = json.loads((EVIDENCE / 'security-probe.json').read_text(encoding='utf8'))
live = json.loads((EVIDENCE / 'live-claude-code.json').read_text(encoding='utf8'))
deletion = (EVIDENCE / 'live-deletion.txt').read_text(encoding='utf8')
xss = next(r['value'] for r in json.loads((SHOTS / 'a2a-viewer-steps-log.json').read_text(encoding='utf8'))['results'] if r.get('step') == 'xss check')

live_rows = ''
for word, v in live.items():
    for t in v.get('turns', []):
        if word in (t.get('prompt') or '') or word in (t.get('response') or ''):
            live_rows += f"<tr><td><code>{word}</code></td><td>{v['ref']}…</td><td>{t['seq']}</td><td>{t['prompt'][:70]}{'…' if len(t['prompt']) > 70 else ''}</td><td>{(t['response'] or '').splitlines()[0][:40]}</td><td>{t['prompt_at'][11:19]} → {t['response_at'][11:19]}</td><td>{' → '.join(x.replace('tool_use_', '') for x in v['timeline'][:6])}</td></tr>"

probe_rows = ''.join(f'<tr><td>{k}</td><td><code>{v}</code></td></tr>' for k, v in probe.items())

# ------------------------------------------------------------------ figures
n = iter(range(1, 100))
F = []
F.append(figure(img(SHOTS / 'V01-list-1920.png'), next(n), 'Personal history: conversation list (synthetic data)', 'HIS, SUM-06, MON-14',
                'States shown once per conversation; troubleshooting hints visible', 'One status badge per item (BUG-02 fixed); Codex trust hint in the header', 'PASS'))
F.append(figure(img(SHOTS / 'V02-conversation-markdown-task-1920.png'), next(n), 'Markdown, task summary and hostile content', 'HIS-09/10, SUM-01–05, SEC-05',
                'Markdown rendered; agent claims labelled unverified; script, javascript: link and onerror image inert',
                f'Rendered; "A2A did not verify them"; DOM check: <code>{xss}</code>', 'PASS', 'The Markdown table appears as preformatted text: BUG-08 (open, Low).'))
F.append(figure(img(SHOTS / 'V03-conversation-timeline-1920.png'), next(n), 'Activity timeline of a turn', 'HIS-06', 'Events in time order per turn', 'As expected', 'PASS'))
F.append(figure(img(SHOTS / 'V04-long-response-failed-turn-1920.png'), next(n), 'Long answer and a failed turn', 'HIS-08, HIS-11', '60-paragraph answer wraps; failed turn marked', 'As expected, no overflow', 'PASS'))
F.append(figure(img(SHOTS / 'V05-paginated-70-turns-1920.png'), next(n), 'Pagination of a 70-turn conversation', 'HIS-12', '30 turns, then "Load earlier turns"', '30 shown, button present', 'PASS'))
F.append(figure(img(SHOTS / 'V07-search-highlight-1920.png'), next(n), 'Search with highlighting', 'SRCH-03, SRCH-07', 'Matches in prompt, reply and name highlighted', '1 conversation, 3 highlights, "Matched: your prompt, agent message, name"', 'PASS'))
F.append(figure(img(SHOTS / 'V08-search-jump-to-turn-1920.png'), next(n), 'Jump from a search result to its turn', 'SRCH-08', 'The matching turn scrolls into view', 'As expected', 'PASS'))
F.append(figure(img(SHOTS / 'V09-search-empty-1920.png'), next(n), 'Empty search result', 'SRCH-09/10', 'Explains whole-word matching', 'As expected', 'PASS'))
F.append(figure(img(SHOTS / 'V10-filter-provider-codex-1920.png'), next(n), 'Filter by agent', 'SRCH-04', 'Only the 2 Codex conversations', '2 conversations', 'PASS'))
F.append(figure(img(SHOTS / 'V11-filter-bookmarked-1920.png'), next(n), 'Bookmarked only', 'SRCH-06', '1 bookmarked conversation', '1 (★)', 'PASS'))
F.append(figure(img(SHOTS / 'V12-activity-1920.png'), next(n), 'Activity analytics after BUG-05 and BUG-06', 'ACT-01–09',
                'Hand-computed: 1.3 h active, 23 min waiting (session), 1 min approval wait, 82 tool runs, 1 run of 3+ failures, every day of the week on the chart',
                'All values match; "3 tool, 1 turn; 1 run of 3+"; 7 days on the axis', 'FIXED', 'Before the fixes the same data showed "0 runs of 3+" and only the 4 days that had events.'))
F.append(figure(img(SHOTS / 'V13-usage-1920.png'), next(n), 'Usage intelligence (synthetic telemetry)', 'USE-05–09',
                'Totals by period, agent and model; cost labelled as an API-equivalent estimate; charts fill the panel', 'As expected after BUG-03', 'FIXED'))
F.append(figure(img(SHOTS / 'V14-notifications-1920.png'), next(n), 'Notification settings and history', 'NOT-01–08',
                'Settings editable; history entries contain no conversation text', '3 entries: agent, project label and event only', 'PASS'))
F.append(figure(img(SHOTS / 'V15-recording-paused-1920.png'), next(n), 'Recording paused', 'HIS-14', 'Paused state and Resume button', 'As expected', 'PASS'))
F.append(pair(img(SHOTS / 'T01-before-rename-1366.png', 900), img(SHOTS / 'T02-after-rename-project-1366.png', 900), next(n), 'Manual name and project label', 'SUM-09–11',
              'Name and project saved and shown', '"Changelog summary (renamed) ✎", project "release-notes"; reset restored the automatic title (T03)', 'PASS'))
F.append(pair(img(SHOTS / 'V21-conversation-390.png', 600), img(SHOTS / 'V23-usage-390.png', 600), next(n), 'Phone width (390 × 844)', 'UX-01',
              'No horizontal overflow; code scrolls inside its block', 'No overflow on list, conversation, activity or usage at 1366, 768 and 390 px', 'PASS', ('Conversation', 'Usage')))
F.append(pair(img(SHOTS / 'V30-locked-no-token-1366.png', 900), img(SHOTS / 'V31-wrong-token-1366.png', 900), next(n), 'Locked viewer', 'SEC-01, UX-05',
              'Without a valid token nothing is shown, only how to open it', 'Locked page in both cases; API answered 401', 'PASS', ('No token', 'Wrong token')))
dash_before = redacted('D2x-overview-768.png', (0, 0, 768, 560), [])
dash_after = redacted('DF2x-overview-768.png', (0, 0, 768, 560), [(586, 34, 628, 58)])
F.append(pair(img(dash_before, 760), img(dash_after, 760), next(n), 'Dashboard at 768 px (real deployment, login name redacted)', 'UX-03, BUG-07',
              'All counters visible', 'Before: fixed 960 px minimum cut the page off. After: two columns fit', 'FIXED'))
phone_before = redacted('D2x-overview-390.png', (0, 0, 390, 600), [])
phone_after = redacted('DF2x-overview-390.png', (0, 0, 390, 600), [(243, 352, 281, 380)])
F.append(pair(img(phone_before, 390), img(phone_after, 390), next(n), 'Dashboard at 390 px (real deployment, login name redacted)', 'UX-03, BUG-07',
              'Usable on a phone', 'Before: content cut off at the right. After: navigation above, content full width', 'FIXED'))

# ------------------------------------------------------------------ page
CSS = '''
@page { size: A4; margin: 16mm 14mm 16mm 14mm; }
@page wide { size: A4 landscape; margin: 12mm; }
* { box-sizing: border-box; }
body { font: 10pt/1.45 "Segoe UI", system-ui, sans-serif; color: #1c2230; }
h1 { font-size: 20pt; margin: 0 0 6pt; color: #0b1b33; }
h2 { font-size: 14pt; color: #0b1b33; border-bottom: 2px solid #1d7fa3; padding-bottom: 3pt; margin: 18pt 0 8pt; break-after: avoid; }
h3 { font-size: 11.5pt; color: #0b1b33; margin: 12pt 0 4pt; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
code { font: 8.5pt Consolas, monospace; background: #eef2f6; padding: 0 2px; border-radius: 2px; }
pre { font: 8pt/1.35 Consolas, monospace; background: #0f1722; color: #d7e3f0; padding: 8pt; border-radius: 4px; white-space: pre-wrap; break-inside: avoid; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0 10pt; font-size: 8.5pt; }
th, td { border: 1px solid #d5dce5; padding: 3pt 5pt; vertical-align: top; text-align: left; }
th { background: #eef3f8; color: #0b1b33; }
tr { break-inside: avoid; }
.pill { display: inline-block; padding: 0 6px; border-radius: 9px; font-size: 7.5pt; font-weight: 700; color: #fff; }
.pill.pass { background: #1f8a4c; } .pill.fixed { background: #1d6fd0; } .pill.blocked { background: #c27c0e; }
.pill.fail { background: #c0392b; } .pill.na { background: #7a8594; }
.cover { height: 255mm; display: flex; flex-direction: column; break-after: page; }
.band { background: linear-gradient(135deg, #0b1b33, #12395c); color: #fff; padding: 22mm 14mm 14mm; margin: -16mm -14mm 0; }
.band h1 { color: #fff; font-size: 26pt; } .band .sub { color: #9fd3e6; font-size: 11pt; }
.verdict { margin: 12mm 0 8mm; border-left: 5px solid #c27c0e; background: #fff8ec; padding: 10pt 12pt; font-size: 11pt; }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8pt; }
.kpi { border: 1px solid #d5dce5; border-radius: 6px; padding: 8pt; }
.kpi .v { font-size: 18pt; font-weight: 700; color: #0b1b33; } .kpi .l { font-size: 8pt; color: #5b6676; }
.meta { margin-top: auto; font-size: 8.5pt; color: #5b6676; }
figure { margin: 0 0 12pt; break-inside: avoid; }
figure img { width: 100%; border: 1px solid #c9d2dc; border-radius: 4px; display: block; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8pt; align-items: start; }
.lbl { font-size: 8pt; font-weight: 700; color: #5b6676; margin-bottom: 2pt; text-transform: uppercase; }
figcaption { font-size: 8.5pt; margin-top: 4pt; }
table.cap { margin: 3pt 0 0; font-size: 8pt; } table.cap th { width: 60pt; }
.note { color: #7a5a0e; margin: 3pt 0 0; }
.wide { page: wide; }
.wide table { font-size: 7.4pt; }
.page { break-before: page; }
.toc li { margin: 2pt 0; }
'''

TOC = ['Final completion report', 'Visual proof', 'Live and security evidence', 'Appendix A — Release readiness',
       'Appendix B — Test report', 'Appendix C — Bug report', 'Appendix D — Test matrix (122 tests)', 'Appendix E — Security review and addendum']

html = f'''<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>A2A individual V1 — acceptance test report</title><style>{CSS}</style></head><body>
<section class="cover"><div class="band"><div class="sub">A2A · AI agent control plane</div><h1>Individual V1<br>Acceptance Test Report</h1>
<div class="sub">24 December 2026 · branch <code style="background:#ffffff22;color:#fff">main</code> · commits 477be51, aee326e</div></div>
<div class="verdict"><b>Verdict:</b> ready for personal use with Claude Code on this computer. <b>Not production-ready.</b>
Codex is unverified (no hook events until its hooks are trusted); token-usage export has not run live; Windows toasts were not seen on screen.</div>
<div class="kpis">
<div class="kpi"><div class="v">122</div><div class="l">acceptance tests</div></div>
<div class="kpi"><div class="v">113</div><div class="l">passed (10 after a fix)</div></div>
<div class="kpi"><div class="v">0</div><div class="l">open failures</div></div>
<div class="kpi"><div class="v">9</div><div class="l">blocked (owner action)</div></div>
<div class="kpi"><div class="v">92.6%</div><div class="l">pass rate, blocked = not passed</div></div>
<div class="kpi"><div class="v">684/684</div><div class="l">reporter tests</div></div>
<div class="kpi"><div class="v">83/83</div><div class="l">dashboard tests</div></div>
<div class="kpi"><div class="v">391/393</div><div class="l">server tests (load timeouts)</div></div>
<div class="kpi"><div class="v">10 / 8</div><div class="l">bugs found / fixed</div></div>
<div class="kpi"><div class="v">0</div><div class="l">Critical or High open</div></div>
<div class="kpi"><div class="v">0</div><div class="l">private-text matches on server</div></div>
<div class="kpi"><div class="v">~85%</div><div class="l">feature completion</div></div>
</div>
<h3 style="margin-top:10mm">Contents</h3><ol class="toc">{''.join(f'<li>{t}</li>' for t in TOC)}</ol>
<p class="meta">Internal acceptance test by the development assistant; not an independent security audit. Screenshots use synthetic
conversations; the four dashboard captures come from the real deployment with the login name redacted. Nothing was pushed or published.</p>
</section>

<section>{md(ROOT / 'FINAL_COMPLETION_REPORT.md')}</section>

<section class="page"><h2>Visual proof</h2>
<p>Captured on the final build with an isolated headless Edge driven over the DevTools protocol
(<code>evidence/cdp-shot.mjs</code>). Viewer screenshots come from a separate viewer filled with synthetic conversations
(<code>evidence/synthetic-viewer.mjs</code>), never the real history.</p>
{''.join(F)}</section>

<section class="page"><h2>Live and security evidence</h2>
<h3>Real Claude Code 2.1.168 sessions, read back from the personal history</h3>
<p>Four sessions in a scratch folder, two pairs run in parallel and one resumed with <code>--resume</code>. Each unique
word was found in exactly one conversation (isolation), and every timeline was in time order. Source: <code>evidence/live-claude-code.json</code>.</p>
<table><tr><th>Word</th><th>Conversation</th><th>Turn</th><th>Prompt (exact)</th><th>Reply (first line)</th><th>Prompt → reply (UTC)</th><th>Timeline</th></tr>{live_rows}</table>
<h3>Deletion of the test conversations</h3>{code(deletion)}
<h3>Privacy boundary</h3>
<table><tr><th>Where searched for the 6 test words</th><th>Matches</th></tr>
<tr><td>Server database dump (<code>pg_dump</code>, 1.8 MB)</td><td>0</td></tr><tr><td>Server container log</td><td>0</td></tr>
<tr><td>Database container log</td><td>0</td></tr><tr><td>Reporter folder outside <code>personal/</code> (queue, diagnostics)</td><td>0</td></tr>
<tr><td>Encrypted personal <code>history.db</code></td><td>0</td></tr></table>
<p>The server received only category events for these sessions (session start, prompt submitted, tool category, stop, end).</p>
<h3>Usage receiver attack (BUG-01) — 80,000 fabricated records</h3>
<table><tr><th>Measure</th><th>Before fix (716d203)</th><th>After fix (477be51)</th></tr>
<tr><td>Conversations created from nothing</td><td>{before['result']['conversations_after'] - before['result']['conversations_before']}</td><td>{after['conversations_after'] - after['conversations_before']}</td></tr>
<tr><td>Real conversation still present</td><td>{before['result']['real_conversation_still_present']}</td><td>{after['real_conversation_still_present']}</td></tr>
<tr><td>Fabricated output tokens counted</td><td>{before['result']['fabricated_output_tokens']:,}</td><td>{after['fabricated_output_tokens']:,}</td></tr>
<tr><td>Time to process</td><td>{before['result']['ms'] / 1000:.0f} s</td><td>{after['ms'] / 1000:.1f} s</td></tr></table>
<h3>Security probes</h3><p>Synthetic viewer and the real usage receiver (refused requests only). Source: <code>evidence/security-probe.json</code>.</p>
<table><tr><th>Probe</th><th>Result</th></tr>{probe_rows}</table>
<h3>Reliability</h3>
<table><tr><th>Scenario</th><th>Observed</th></tr>
<tr><td>Server image rebuilt and recreated</td><td>Healthy in 12 s; 0 events waiting</td></tr>
<tr><td>Server stopped</td><td>Reporter: "4 events waiting", "Delivery: failing (4 attempts in a row)"</td></tr>
<tr><td>Server started again</td><td>6 → 0 events waiting within 9 s; 0 duplicate event IDs on the server</td></tr>
<tr><td>Reporter restarted</td><td>Running in 4 s; test conversation and its custom name kept</td></tr>
<tr><td>Garbage history file</td><td>Refused and left untouched; wrong key refused</td></tr>
<tr><td>Reporter at rest (60 s)</td><td>0.1 % of one core, 108 MB, 293 handles (baseline 3.0 %, 115 MB)</td></tr></table>
<h3>Automated suites on the final build</h3>
<table><tr><th>Suite</th><th>Command</th><th>Result</th><th>Time</th></tr>
<tr><td>Reporter</td><td><code>node --test --test-concurrency=1 dist/test/*.test.js</code></td><td>684 / 684</td><td>22.8 min</td></tr>
<tr><td>Server</td><td><code>node --test --test-concurrency=1 "dist/server/test/**/*.test.js"</code></td><td>391 / 393 (BUG-10)</td><td>12.4 min</td></tr>
<tr><td>Dashboard</td><td><code>npx vitest run</code></td><td>83 / 83</td><td>13 s</td></tr>
<tr><td>Dependencies</td><td><code>npm audit</code> ×3</td><td>0 vulnerabilities</td><td>—</td></tr></table>
</section>

<section class="page"><h2>Appendix A — Release readiness</h2>{md(ROOT / 'RELEASE_READINESS.md').replace('<h1>', '<h3>').replace('</h1>', '</h3>')}</section>
<section class="page"><h2>Appendix B — Test report</h2>{md(ROOT / 'TEST_REPORT.md').replace('<h1>', '<h3>').replace('</h1>', '</h3>').replace('<h2>', '<h3>').replace('</h2>', '</h3>')}</section>
<section class="page"><h2>Appendix C — Bug report</h2>{md(ROOT / 'BUG_REPORT.md').replace('<h1>', '<h3>').replace('</h1>', '</h3>').replace('<h2>', '<h3>').replace('</h2>', '</h3>')}</section>
<section class="page wide"><h2>Appendix D — Test matrix (122 tests)</h2>{md(ROOT / 'TEST_MATRIX.md').replace('<h1>', '<h3>').replace('</h1>', '</h3>').replace('<h2>', '<h3>').replace('</h2>', '</h3>')}</section>
<section class="page"><h2>Appendix E — Security review and addendum</h2>{md(REPO / 'docs' / 'SECURITY_REVIEW_2026-12.md').replace('<h1>', '<h3>').replace('</h1>', '</h3>').replace('<h2>', '<h3>').replace('</h2>', '</h3>')}</section>
</body></html>'''

Path(sys.argv[1]).write_text(html, encoding='utf8')
print(f'{len(html) // 1024} KB, {len(F)} figures')
# PDF: msedge --headless=new --no-pdf-header-footer --print-to-pdf=<out.pdf> file:///<out.html>
