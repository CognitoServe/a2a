"""Builds the A2A 0.2.2 development report. Usage: python build-report.py <out.html>, then print it to PDF with Edge:
msedge --headless=new --no-pdf-header-footer --print-to-pdf=<out.pdf> file:///<out.html>
Texts are written by hand from the code and the evidence files; screenshots show invented data only."""
import base64, sys
from pathlib import Path

SHOTS = Path(__file__).resolve().parent.parent / 'screenshots'
TAG = {'done': 'Done', 'live': 'Done, not tried live', 'part': 'Partly', 'no': 'Not possible'}
figures = 0


def req(*rows):
    body = ''.join(f'<tr><td><b>{a}</b></td><td><span class="tag {s}">{TAG[s]}</span></td><td>{t}</td></tr>' for a, s, t in rows)
    return f'<table class="req"><thead><tr><th>You asked for</th><th>Status</th><th>What exists</th></tr></thead><tbody>{body}</tbody></table>'


def table(head, rows, cls=''):
    return f'<table class="{cls}"><thead><tr>' + ''.join(f'<th>{h}</th>' for h in head) + '</tr></thead><tbody>' + ''.join('<tr>' + ''.join(f'<td>{c}</td>' for c in r) + '</tr>' for r in rows) + '</tbody></table>'


def fig(name, caption, cls=''):
    global figures
    figures += 1
    data = base64.b64encode((SHOTS / f'{name}.png').read_bytes()).decode()
    return f'<figure class="{cls}"><img src="data:image/png;base64,{data}" alt=""><figcaption><b>Figure {figures}.</b> {caption}</figcaption></figure>'


def pair(a, b):
    return f'<div class="pair">{a}{b}</div>'


def items(*texts):
    return '<ul>' + ''.join(f'<li>{t}</li>' for t in texts) + '</ul>'


P = []
P.append(f'''<section class="first"><p class="kicker">Development report · 25 December 2026, second edition</p><h1>A2A 0.2.2: the workspace expansion</h1>
<p class="lead">All ten blocks are built, and 0.2.2 is running on your server and in your installed app. Antigravity has
now been tested with live conversations, which exposed a bug that is fixed in the code but not yet in your installed app. Two connections
have never been tried with a real account: a private GitHub repository, and a real Slack or Discord channel. Most new
features are also not switched on for you yet, so your own pages look emptier than the screenshots here. The three areas you named come first below.</p>
<h2>Status by block</h2>''')
P.append(table(['Block', 'Status', 'What is still open'], [
    ['1. Antigravity', '<span class="tag done">Done</span>', 'Your installed app needs an update for the fix of WE-08. Replies, tokens, failed commands, permission requests and session end are not given by Antigravity'],
    ['2. Daily workspace', '<span class="tag done">Done</span>', 'The tray menu was tested as text and data, not looked at on screen'],
    ['3. Project intelligence', '<span class="tag done">Done</span>', 'None'],
    ['4. GitHub', '<span class="tag live">Done, not tried live</span>', 'Public repositories were read for real; a private one with a real token was not'],
    ['5. Knowledge library', '<span class="tag done">Done</span>', 'None'],
    ['6. Resource intelligence', '<span class="tag done">Done</span>', 'Subscription limits are not available from any of the three agents'],
    ['7. Team collaboration', '<span class="tag done">Done</span>', 'Tested with invented members, not with a real team'],
    ['8. Slack, Discord, webhooks', '<span class="tag live">Done, not tried live</span>', 'Tested against a local HTTPS server, not real channels'],
    ['9. Design', '<span class="tag done">Done</span>', 'No screen reader or high-contrast test'],
    ['10. Validation', '<span class="tag done">Done</span>', 'The untested items above, plus a second computer'],
]))
P.append('''<p class="key"><span class="tag done">Done</span> built and tested. <span class="tag live">Done, not tried live</span> built and tested with
documented or invented data, but never against the real service. <span class="tag no">Not possible</span> the agent does not provide it.</p></section>''')

P.append('<section><h2>What is switched on in your installation</h2><p>Checked in your installed 0.2.2 on 25 December. Every new page answers. This is what each one has to work with today:</p>')
P.append(table(['Feature', 'Now', 'To use it'], [
    ['Today, recovery, search, calendar, failures, replay', '<span class="tag done">Active</span>', 'Nothing. They use the history you already record'],
    ['Claude Code and Codex', '<span class="tag done">Connected</span>', 'Nothing'],
    ['Antigravity', '<span class="tag done">Connected</span>', 'Connected on 25 December with your approval. Until the update, a message you send while Antigravity is still working is recorded with the text of the message before it, or not at all'],
    ['Projects, overlaps, project reports', '<span class="tag off">Empty</span>', 'Personal history, <i>Projects</i>, <i>Add a folder</i>. No folder has a name yet, so there is nothing to group'],
    ['GitHub', '<span class="tag off">Not set up</span>', '<i>Projects</i>, <i>GitHub</i>: add a repository as owner/name. A token is needed for private ones only'],
    ['Tokens, cost, token budgets, trends', '<span class="tag off">No data</span>', 'Usage export is off in Claude Code and Codex. Turning it on changes their settings (<code>a2a.js usage enable</code> shows the change first), so it waits for your decision'],
    ['Notifications, budget alerts, Slack and Discord', '<span class="tag off">Off</span>', 'The bell, <i>Settings</i>, <i>Notifications on</i>. Destinations send nothing while this is off'],
    ['Library', '<span class="tag off">Empty</span>', '<i>Save to library</i> on any prompt or answer, or <i>Library</i>, <i>New item</i>'],
    ['Team pages', '<span class="tag off">One member</span>', 'The pages work, but handoffs and overlaps need a second person in the workspace'],
]) + '</section>')

P.append('<section><h2>Block 1: Google Antigravity</h2><p>A2A registers four documented hooks in one group named <code>a2a</code>: session start, model call, tool finished, and stop. The hook prints nothing and exits 0, so it can never answer for the person or change what the agent does. A2A deliberately leaves out the hook that decides whether a tool may run.</p>')
P.append(req(
    ('Desktop and CLI discovery', 'done', 'Finds the app, the IDE and the <code>agy</code> command with their versions, in the documented places only'),
    ('Guided connection and consent', 'done', 'A tick box in the app\'s setup, with a list of what changes and what A2A then sees. The command line shows a preview first'),
    ('Session identification', 'done', 'By conversation ID, turned into a keyed reference. Subagents count towards their main conversation'),
    ('Lifecycle monitoring', 'done', 'Start, prompt, finished turn and failed turn. A closed session is only inferred, once no Antigravity program is running'),
    ('Tool activity', 'done', 'The kind of tool only (reading, editing, command…). Names, arguments and results are dropped. A command that fails is counted as a finished tool, because the hook does not say that it failed'),
    ('Model identification', 'done', 'Kept in personal history only, never sent to the server'),
    ('Prompt history', 'done', 'Encrypted, on this computer'),
    ('Final response history', 'no', 'Hooks do not contain the reply. A2A says "not available" and does not read transcript files'),
    ('Usage metrics', 'no', 'Hooks do not contain token counts. They are shown as "not reported", never as zero'),
    ('Connection diagnostics', 'done', 'Hook state, last event, versions, and a group the person switched off'),
    ('Safe installation and removal', 'done', 'Other hook groups are kept, installing twice changes nothing, and an unreadable file is left alone'),
    ('Compatibility checks', 'done', 'Needs app 2.33.0 or CLI 1.5.22. The IDE documents no minimum, so it is connected with a note'),
))
P.append('<h3>The three agents compared</h3>')
P.append(table(['What A2A gets', 'Claude Code', 'Codex', 'Antigravity'], [
    ['Session start, prompts, tools, turn end', 'yes', 'yes', 'yes'], ['Final reply', 'yes', 'yes', 'not given'],
    ['Token counts (after opting in)', 'yes', 'yes', 'not given'], ['Cost estimate', 'yes, its own', 'not given', 'not given'],
    ['Permission requests', 'yes', 'yes', 'not given'], ['Subscription limits', 'not given', 'not given', 'not given'],
    ['Failed tools', 'yes', 'not given', 'partly: not failed commands'], ['Tested with a real session of this version', 'yes, 2.1.168', 'yes, 0.179.0', 'yes, app 2.42.0'],
]))
P.append('<h3>Evidence</h3>' + items(
    'Automated tests use payloads with every documented field, real hook processes, and commands run by Windows itself.',
    'In the integration run, an Antigravity session delivered 5 of 5 events alone. Six sessions of all three agents at once delivered 45 of 45.',
    '<b>Live:</b> five real conversations in the Antigravity app. Session start, prompts, tools, turn ends and the model arrived. For the first two, all 16 events reached the server, and none of the conversation text or the model name did.',
    '<b>Found live:</b> a message sent while Antigravity was working was recorded with the text of the message before it, or not at all (WE-08). Antigravity gives the hook the old text when such a turn starts and the right one when it ends. A2A now uses both.',
    '<b>Fix checked live:</b> the fixed version ran beside your installed one on the same four messages. The fixed one kept all four; the installed one lost one and recorded another wrongly.',
    '<b>Not tried:</b> the Antigravity IDE and the command line version.'))
P.append(fig('app-agents', 'The consent step in the desktop app, including what Antigravity does not provide. The agent tick boxes appear above this list when agents are found.') + '</section>')

P.append('<section><h2>Block 4: GitHub</h2><p>Your computer reads GitHub directly, and nothing it reads goes to the A2A server. A single function makes the requests: GET only, to <code>api.github.com</code> only, following no redirect. No code exists that could change a repository.</p>')
P.append(req(
    ('Account connection', 'live', 'A fine-grained token, stored encrypted and never shown again. Classic tokens are refused because they cannot be limited to reading'),
    ('Repository selection', 'done', 'Up to 20 repositories, each of which can be tied to a project'),
    ('Issues, pull requests, commits', 'done', 'The latest 50 of each per repository, with state, author and branch'),
    ('CI workflow status', 'done', 'The latest 50 runs with their result'),
    ('Repository activity timeline', 'done', 'All four kinds in one list, filtered by repository and kind'),
    ('Sessions linked to artifacts', 'done', 'Suggested by same branch, by number in the session\'s name, or by commit time. Every suggestion gives its reason'),
    ('Confirmed or inferred', 'done', 'Suggestions read "Possibly". Only you can confirm one, and one you dismiss does not return'),
    ('Minimum permissions', 'done', 'The page lists four read permissions. A2A cannot see which permissions a token really has, and says so'),
    ('No writing', 'done', 'No pull requests, pushes or changes. A test checks that every request is a GET'),
))
P.append('<h3>Evidence and limits</h3>' + items(
    '<b>Live:</b> read 27 issues, 50 pull requests, 7 CI runs and 3 commits from GitHub\'s public sample repository. A missing repository and a made-up token were each reported correctly.',
    '<b>Not tried:</b> a real token, a private repository, GitHub Enterprise.',
    '<b>Limits:</b> A2A reads when you open the page or press Refresh, never in the background. Suggestions need a repository tied to a project. There is no "Sign in with GitHub" button, because that needs an app registered in your name.'))
P.append(fig('viewer-github-activity', 'Pull requests, issues, commits and CI runs, with suggested sessions to confirm or reject.', 'wide') + (fig('viewer-github', 'Adding a repository, and the steps for a read-only token.')) + '</section>')

P.append('<section><h2>Block 3: Project intelligence</h2><p>A project is a name you give a folder. Sessions of all agents in that folder are then grouped under it. The folder path never leaves this computer.</p>')
P.append(req(
    ('Project dashboards', 'done', 'Sessions, prompts, observed activity, tool runs, failures and tokens for each project'),
    ('Repository and branch, with consent', 'done', 'A name is saved only after you agree to a sentence that says who will see it. The branch is optional and off'),
    ('Activity timeline', 'done', 'The latest events of the project, across agents'),
    ('Project usage', 'done', 'Per agent. Tokens appear only for agents that report them'),
    ('Associated sessions, across agents', 'done', 'One list with Claude Code, Codex and Antigravity together'),
    ('Overlap warnings', 'done', 'Two sessions that edited the same project within half an hour, unless their branches are known to differ. Always called "potential, inferred", because A2A does not know the files'),
    ('Daily and weekly reports', 'done', 'Shown before you copy or save them as Markdown. Session names and agent text are left out unless you include them'),
))
P.append('<h3>Evidence</h3>' + items('Tests cover grouping, the overlap rules (same project and time yes; other branch or hours apart no), exact day and week limits, and refusal without consent.',
    'The integration run put one project across three agents, and its daily report held no conversation text.'))
P.append(fig('viewer-project', 'One project across three agents. Antigravity\'s tokens read "not reported".', 'wide') + (fig('viewer-projects', 'All projects, and naming a folder with explicit agreement.')) + '</section>')

P.append('<section><h2>Block 2: Daily workspace</h2>')
P.append(req(
    ('Daily briefing, attention overview', 'done', '<i>Today</i> is the first page: what needs you first, what is working, what finished, and the counts since midnight'),
    ('Recent sessions, activity calendar', 'done', 'On the same page'),
    ('Session recovery', 'done', '<i>Pick up again</i> gives the agent\'s own resume command and a written summary to copy. A2A starts nothing. Sessions recorded before 0.2.2 have no command'),
    ('Global search, command palette', 'done', 'Ctrl K: pages, actions, projects, conversations, library and GitHub in one list. Conversations are found by whole words, because the index holds no readable text'),
    ('Notification centre', 'done', 'The bell: what is new, a filter and the settings'),
    ('Live tray', 'live', 'Counts and sessions by agent, project and state. The texts and data are tested; the menu itself was not looked at'),
))
P.append(pair(fig('viewer-today', '<i>Today</i>, with an approval and a failure at the top.'), fig('viewer-resume', 'Picking a session up again: a command to copy and its context.')) + '</section>')

P.append('<section><h2>Block 5: Knowledge library</h2>')
P.append(req(
    ('Prompts, snippets, solutions, findings, discoveries', 'done', 'Five categories, saved by hand or from a conversation. Up to 5,000 items'),
    ('Tags, projects, search, bookmarks', 'done', 'With filters for each'),
    ('Link to the source conversation', 'done', 'Kept when an item is saved from a conversation'),
    ('Export and import', 'done', 'Plain JSON. Importing the same file twice adds nothing'),
    ('Encrypted and local, no AI service', 'done', 'Title, text, tags and project cannot be read in the file. No model and no outside service is used'),
))
P.append('<p>The library stays when you delete all history in the viewer. The command <code>personal delete --all</code> can also delete the key and with it the library; it says so first.</p>')
P.append(fig('viewer-library', 'The library with categories, tags and bookmarks.'))
P.append('<h2>Block 6: Resource and performance intelligence</h2>')
P.append(req(
    ('Comparing agents, models and sessions', 'done', 'Agents side by side, a table of models, and two to four sessions next to each other'),
    ('Budgets and alerts', 'done', 'Your own amounts of tokens, prompts or estimated cost. One alert at 80% and one when reached. An agent is never stopped'),
    ('Provider limits', 'no', 'No agent gives them to A2A. The page says "Unavailable" and does not guess'),
    ('API-equivalent cost', 'part', 'Claude Code\'s own estimate only. Codex and Antigravity report no cost'),
    ('Token efficiency trends', 'done', 'Twelve weeks per agent, for agents that report tokens'),
    ('Recurring failures', 'done', 'Three or more of one kind in at least two sessions. A2A sees the kind of tool, not the error. Codex does not report failures, and Antigravity does not report failed commands'),
    ('Weekly usage report', 'done', 'Part of the weekly report, compared with the week before'),
    ('Activity replay', 'done', 'Steps through recorded events. It runs nothing'),
    ('Measurement quality', 'done', 'Comparison figures are marked reported, observed, calculated or estimated; missing ones say "not reported"'),
))
P.append(pair(fig('viewer-compare', 'Each row says how sure its numbers are.'), fig('viewer-budgets', 'Budgets, including one that says which agent it cannot count.')) + '</section>')

P.append('<section><h2>Block 7: Team collaboration</h2><p>The server stores a text only when its author writes it on the Team page, sees who will read it, and confirms. Conversations never go there.</p>')
P.append(req(
    ('Activity feed, shared projects', 'done', 'The last 7 days and 30 days, limited to what each person shares'),
    ('Approved handoffs', 'done', 'To everyone or to one person. One to a single person is hidden from everyone else, owners included'),
    ('Shared task summaries', 'done', 'Written by people. A2A does not generate them'),
    ('Standup reports', 'done', 'By day or week, exported as Markdown'),
    ('Opt-in usage', 'done', 'Prompts, tool runs and failures per day. Off by default and never ranked. Tokens and cost stay on each computer'),
    ('Overlap warnings', 'done', 'Between people, with the same "potential" wording'),
    ('Notification preferences', 'done', 'Three kinds, each can be switched off. A number beside <i>Team</i>; there is no e-mail'),
    ('Sharing controls, audit history', 'done', 'Sharing level, hidden projects and usage are separate choices. Owners and admins see who changed what, without texts'),
    ('Isolation between workspaces', 'done', 'Membership checks in the server, and row-level security in the database'),
))
P.append(pair(fig('team-activity', 'The team feed with a potential overlap. People are invented.'), fig('team-form-check', 'The confirmation before anything is shared.')) + '</section>')

P.append('<section><h2>Block 8: Slack, Discord and webhooks</h2><p>Your computer sends these messages, not the A2A server.</p>')
P.append(req(
    ('Slack and Discord notifications', 'live', 'You choose the kinds for each destination. Project names are off unless you allow them, and nobody can be mentioned'),
    ('Outgoing webhooks', 'live', 'Signed, so the receiver can check that they come from you'),
    ('Exportable reports', 'done', 'Saved as Markdown, or sent to a destination by hand after you read them. There is no schedule'),
    ('Protected addresses', 'done', 'Encrypted, never shown again, never in an error text'),
    ('Checked destinations', 'done', 'HTTPS with a valid certificate only. Private and local addresses are refused, also when a name changes later'),
    ('Bounded retries', 'done', 'Four tries in about three minutes. An address that no longer exists is paused'),
))
P.append(pair(fig('viewer-notifications', 'Notifications and three destinations, one of them paused.'), fig('viewer-destination', 'Adding a destination. The address is not shown again.')))
P.append('<h2>Block 9: Design</h2><p>The dashboard, the personal history viewer and the desktop app now share one set of colours and type, and a test compares them. Every new page and dialog was looked at. Twelve viewer pages were checked at desktop and phone width: nothing overflowed, no control lacked a name, and the lowest text contrast was 4.7 to 1 (the accessibility standard asks for 4.5).</p>')
P.append(fig('app-home', 'The desktop app in the new design.') + '</section>')

P.append('<section><h2>Test results</h2><p>The full suites ran on 25 December before the update. The feature tests and the integration run were repeated for this report on the installed version\'s code.</p>')
P.append(table(['What was run', 'Result', 'When'], [
    ['Reporter: all automated tests', '741 of 741', '25 Dec, before the update'], ['Server: all automated tests', '434 of 434 (*)', '25 Dec, before the update'],
    ['Dashboard: all automated tests', '108 of 108', '25 Dec, before the update'],
    ['Antigravity, GitHub, webhooks and workspace tests', '52 of 52', 'repeated for this report'], ['Team pages, server side', '10 of 10', 'repeated for this report'],
    ['Three agents together, offline and recovery', '17 of 17', 'repeated for this report'],
    ['Real Claude Code and Codex sessions at once', '8 of 8', '25 Dec'], ['Desktop app and two people in separate browsers', '51 of 51', '25 Dec'],
    ['Installer: upgrade, uninstall, reinstall', '20 of 20', '25 Dec, before the last style change'], ['Data written by 0.2.1, opened by the new version', '9 of 9', '25 Dec'],
    ['With the Antigravity fix: reporter, all automated tests', '744 of 744 (**)', '25 Dec, second edition'], ['With the Antigravity fix: three agents together', '17 of 17', '25 Dec, second edition'],
    ['Known vulnerabilities in dependencies', '0', '25 Dec'],
]))
P.append('<p class="small">(*) In the first run nine server tests were cancelled by a fault in the tests themselves (WE-07). That part was fixed and run again in full: 110 of 110.</p>')
P.append('<p class="small">(**) In the full run one start-up test took 9.4 seconds where it allows 9, while four test groups ran at once. Its whole file then passed when run alone.</p>')
P.append('<h3>Speed</h3><p>With 2,000 invented prompts, pages opened in up to 122 ms and search in up to 500 ms in two of three runs. The third was about four times slower throughout, and the cause was not found. The hook that runs beside your agent took 158 to 336 ms (median, with up to six at once).</p>')
P.append('<h2>Bugs found</h2>')
P.append(table(['ID', 'Severity', 'What was wrong', 'State'], [
    ['WE-01', '<b>Critical</b>', 'Every version up to 0.2.1 encrypted personal history with a key of zeros instead of yours. Anyone who copied the file could read it', 'Fixed. On your computer all 280 stored texts were encrypted again and checked. One backup, from 25 December, is still in the old form'],
    ['WE-02', 'High', '<b>My mistake.</b> A test wrote A2A\'s hooks into your real Antigravity settings for about an hour on 24 December', 'Removed, and a test now guards against it. Whether an empty hooks file existed before is not known'],
    ['WE-03', 'Medium', 'The viewer claimed that activity is encrypted too. Times, tool kinds, model names and project names are not', 'The text now says so'],
    ['WE-04', 'Low', 'Some table rows worked with the mouse only', 'Fixed'], ['WE-05', 'Low', 'Navigation problems on narrow screens', 'Fixed'],
    ['WE-06', 'Low', 'The desktop app still had the old look', 'Fixed'], ['WE-07', 'Tests only', 'Tests that failed depending on the time of day or a random password', 'Fixed'],
    ['WE-08', 'Medium', 'Antigravity: a message sent while the agent was working was recorded with the previous message\'s text, or not at all', 'Fixed and checked live, not yet in your installed app. What was recorded wrongly during the tests stays'],
    ['Open', 'Low', 'Found for this report: the status command says Antigravity reports "only in folders set up with --project". When it is not connected at all, it should say that', 'Not fixed yet'],
], 'nowrap') + '</section>')

P.append('<section><h2>Security</h2>' + items(
    'Reviewed by me, the author of the code. <b>This is not an independent audit.</b>',
    'On your computer, A2A can only connect to your A2A server, GitHub, and the destinations you add. Certificates are always checked.',
    'In the integration run, the server database held no prompt, reply, path, tool data, model name or agent session ID.',
    'WE-01 stayed unnoticed through earlier reviews because the tests trusted the store\'s own answer. They now decrypt the file from outside.'))
P.append('<h2>Left out on purpose</h2><p>No remote control, remote prompts or remote approval. No productivity scores or completion percentages. No reading of transcript files. No automatic summaries, scheduled reports, or commands from Slack or Discord.</p>')
P.append('<h2>What changed in the code</h2><p>About 6,100 lines were added to the product and 2,100 to its tests. No new dependency. All commits are local; <b>nothing has been pushed</b>.</p>')
P.append(table(['Commit', 'Content'], [
    ['<code>f6b0010</code>', 'Block 1, and the encryption fix'], ['<code>8c8810b</code>', 'Block 2'], ['<code>2df09ac</code>', 'Blocks 3 to 6'], ['<code>c33ffc5</code>', 'Block 7'],
    ['<code>7272b32</code>', 'Block 8'], ['<code>44aca41</code>', 'Block 9'], ['<code>4f647a9</code>', 'Block 10, and the desktop app\'s design'], ['<code>d28f0ed</code>', 'Version 0.2.2, installed for you'],
], 'narrow'))
P.append('<h2>Ready for the public?</h2><p><b>No.</b> It is ready for your own use. A public launch still needs hosting, a domain, a mail provider, registered sign-in clients, a code-signing certificate, a publisher name, a privacy notice and an independent security review.</p>')
P.append('<h2>What I suggest next</h2><ol><li><b>Update the installed app</b>, so that Antigravity messages sent while it works are recorded correctly.</li><li><b>Name one or two project folders.</b> Projects, overlaps and GitHub suggestions all depend on it.</li><li><b>Decide whether to turn on usage export.</b> Without it there are no tokens, costs or trends.</li><li><b>Add one GitHub repository</b>, a public one first.</li></ol>')
P.append('<p class="small">Details: <code>docs/testing/workspace-expansion/README.md</code> and its <code>evidence</code> folder; decisions D-073 to D-082 in <code>docs/DECISIONS.md</code>. All screenshots show invented people, projects and conversations.</p></section>')

CSS = '''@page{size:A4;margin:15mm 14mm}*{box-sizing:border-box}body{margin:0;color:#1d2129;font:10pt/1.48 'Segoe UI',sans-serif}
section+section{margin-top:24px}thead{display:table-header-group}thead tr{break-after:avoid}h1{margin:2px 0 10px;font:600 24pt/1.15 'Segoe UI Variable Display','Segoe UI'}h2{margin:18px 0 6px;font-size:14.5pt;font-weight:600;break-after:avoid}
h3{margin:13px 0 4px;font-size:11pt;break-after:avoid}p{margin:0 0 8px}.lead{font-size:11.5pt;line-height:1.5}.kicker,.small,.key,figcaption{color:#5a6170;font-size:9pt}.key{line-height:2}
table{width:100%;margin:6px 0 10px;border-collapse:collapse;font-size:9.2pt;line-height:1.4}th{padding:5px 8px;border-bottom:1.5px solid #1d2129;text-align:left;font-weight:600}td{padding:5px 8px;border-bottom:1px solid #dfe2e8;vertical-align:top}tr{break-inside:avoid}
.req td:first-child{width:29%}.req td:nth-child(2){width:128px}table.narrow{width:70%}td b{font-weight:600}ul,ol{margin:4px 0 8px;padding-left:18px}li{margin:3px 0}code{font:.92em Consolas,monospace}
.tag{display:inline-block;padding:0 7px;border-radius:9px;font-size:8.4pt;line-height:17px;font-weight:600;white-space:nowrap}.done{background:#dff3e7;color:#14623a}.live{background:#fdeecb;color:#7a4b00}.part{background:#fdeecb;color:#7a4b00}.no,.off{background:#e8eaef;color:#454c5a}
figure{margin:10px 0;break-inside:avoid}img{display:block;width:100%;border-radius:6px}figcaption{margin-top:4px}section>figure{width:68%}section>figure.wide{width:88%}td:first-child{overflow-wrap:normal}.nowrap td:first-child{white-space:nowrap}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;break-inside:avoid}'''
Path(sys.argv[1]).write_text(f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>A2A 0.2.2 development report</title><style>{CSS}</style></head><body>{"".join(P)}</body></html>', encoding='utf-8')
print(figures, 'figures')
