// Reads ONLY the synthetic test conversations from the real personal viewer, found by their unique words.
// Usage: node live-check.mjs WORD...   Prints prompts, final messages, statuses, timeline types and the summary.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const link = JSON.parse(readFileSync(join(homedir(), '.a2a', 'personal', 'viewer.json'), 'utf8')).link;
const base = link.split('#')[0].replace(/\/$/, '');
const auth = { Authorization: `Bearer ${link.split('#')[1]}` };
const get = async (p) => { const r = await fetch(base + p, { headers: auth }); return r.status === 200 ? r.json() : { status: r.status }; };
const out = {};
for (const word of process.argv.slice(2)) {
  const found = await get(`/api/find?q=${encodeURIComponent(word)}`);
  const refs = (found.results ?? found.conversations ?? []).map((r) => r.session_ref ?? r.conversation?.session_ref);
  const entry = { matches: refs.length };
  if (refs.length === 1) {
    const page = await get(`/api/conversations/${refs[0]}`);
    const sum = await get(`/api/conversations/${refs[0]}/summary`);
    entry.ref = refs[0].slice(0, 8);
    entry.provider = page.conversation?.provider;
    entry.title = page.conversation?.title;
    entry.turns = (page.turns ?? []).map((t) => ({ seq: t.seq, prompt: t.prompt, prompt_at: t.prompt_at, response: t.response, response_at: t.response_at, status: t.response_status }));
    entry.timeline = (page.timeline ?? []).map((e) => e.type + (e.activity ? `:${e.activity}` : ''));
    entry.ordered = (page.timeline ?? []).every((e, i, a) => i === 0 || a[i - 1].at <= e.at);
    entry.ended = page.ended;
    entry.state = sum.status?.state ?? sum.state?.state ?? sum.state;
    entry.summary_keys = Object.keys(sum);
    entry.reported = sum.reported;
  }
  out[word] = entry;
}
console.log(JSON.stringify(out, null, 1));
