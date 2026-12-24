// Builds the viewer screenshot steps for cdp-shot.mjs from the synthetic viewer's link.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const link = readFileSync(join(tmpdir(), 'a2a-synthetic-link.txt'), 'utf8').trim();
const base = link.split('#')[0];
const ref = (n) => createHash('sha256').update(n).digest('hex');
const open = (n) => `(document.querySelector('li[data-ref="${ref(n)}"]')||{click(){}}).click(), document.querySelectorAll('#list li').length`;
const search = (q) => `(()=>{const s=document.getElementById('search');s.value=${JSON.stringify(q)};s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return q})()`;
const overflow = `document.documentElement.scrollWidth > innerWidth ? 'horizontal overflow ' + document.documentElement.scrollWidth + '>' + innerWidth : 'no overflow'`;
const steps = [
  { viewport: [1920, 1080] },
  { url: link, wait: 2500 },
  { shot: 'V01-list-1920.png' },
  { name: 'open alpha', eval: open('alpha'), wait: 1500 },
  { shot: 'V02-conversation-markdown-task-1920.png' },
  { name: 'xss check', eval: `JSON.stringify({scripts: document.querySelectorAll('#detail script').length, jsLinks: document.querySelectorAll('#detail a[href^="javascript"]').length, imgs: document.querySelectorAll('#detail img').length, onerror: [...document.querySelectorAll('#detail *')].filter(e=>[...e.attributes].some(a=>a.name.startsWith('on'))).length, code: document.querySelectorAll('#detail pre code, #detail pre').length, tables: document.querySelectorAll('#detail table').length, scriptTextShown: document.getElementById('detail').textContent.includes("<script>alert('xss')</script>")})` },
  { name: 'scroll to timeline', eval: `(()=>{const d=document.getElementById('detail');d.scrollTop=d.scrollHeight;return d.scrollHeight})()` },
  { shot: 'V03-conversation-timeline-1920.png' },
  { name: 'open beta', eval: open('beta'), wait: 1500 },
  { shot: 'V04-long-response-failed-turn-1920.png' },
  { name: 'open gamma', eval: open('gamma'), wait: 1500 },
  { name: 'pagination', eval: `JSON.stringify({turnsShown: document.querySelectorAll('#detail [id^="turn-"]').length, earlierButton: [...document.querySelectorAll('#detail button')].map(b=>b.textContent).filter(t=>/earlier/i.test(t))})` },
  { shot: 'V05-paginated-70-turns-1920.png' },
  { name: 'open delta (working)', eval: open('delta'), wait: 1500 },
  { shot: 'V06-working-session-1920.png' },
  { name: 'search rounding', eval: search('rounding'), wait: 1500 },
  { name: 'search result', eval: `JSON.stringify({items: document.querySelectorAll('#list li').length, marks: document.querySelectorAll('#list mark').length, text: document.getElementById('list').textContent.slice(0,200)})` },
  { shot: 'V07-search-highlight-1920.png' },
  { name: 'jump to turn', eval: `(()=>{const m=document.querySelector('#list li[data-ref] .snip, #list li[data-ref]'); m && m.click(); return !!m})()`, wait: 2000 },
  { shot: 'V08-search-jump-to-turn-1920.png' },
  { name: 'search none', eval: search('zzqqxx'), wait: 1200 },
  { shot: 'V09-search-empty-1920.png' },
  { name: 'filters codex', eval: `(()=>{document.getElementById('search').value='';document.getElementById('filters').open=true;const p=document.getElementById('f-provider');p.value='codex';p.dispatchEvent(new Event('change',{bubbles:true}));return [...p.options].map(o=>o.value).join(',')})()`, wait: 1500 },
  { name: 'filter result', eval: `document.getElementById('list').textContent.slice(0,300)` },
  { shot: 'V10-filter-provider-codex-1920.png' },
  { name: 'bookmarked filter', eval: `(()=>{const p=document.getElementById('f-provider');p.value='';p.dispatchEvent(new Event('change',{bubbles:true}));const b=document.getElementById('f-bookmarked');b.checked=true;b.dispatchEvent(new Event('change',{bubbles:true}));return 1})()`, wait: 1500 },
  { name: 'bookmark result', eval: `document.getElementById('list').textContent.slice(0,300)` },
  { shot: 'V11-filter-bookmarked-1920.png' },
  { name: 'activity', eval: `(()=>{const b=document.getElementById('f-bookmarked');b.checked=false;b.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('activity').click();return 1})()`, wait: 2000 },
  { shot: 'V12-activity-1920.png' },
  { name: 'activity text', eval: `document.getElementById('detail').innerText.slice(0,1500)` },
  { name: 'usage', eval: `document.getElementById('usage').click()`, wait: 2000 },
  { shot: 'V13-usage-1920.png' },
  { name: 'usage text', eval: `document.getElementById('detail').innerText.slice(0,1200)` },
  { name: 'notify', eval: `document.getElementById('notify').click()`, wait: 1500 },
  { shot: 'V14-notifications-1920.png' },
  { name: 'notify text', eval: `document.getElementById('detail').innerText.slice(0,1200)` },
  { name: 'pause', eval: `(()=>{const r=document.getElementById('toggle');r.click();return r.id+':'+r.textContent})()`, wait: 1500 },
  { shot: 'V15-recording-paused-1920.png' },
  { name: 'status text', eval: `document.getElementById('status').innerText + ' | ' + (document.getElementById('rec')||{}).textContent + ' | ' + (document.getElementById('toggle')||{}).textContent` },
  { name: 'resume', eval: `(()=>{const r=document.getElementById('toggle');r.click();return r.textContent})()`, wait: 1200 },
  { name: 'hash jump', eval: `(location.hash='session=${ref('gamma')}&turn=3', 1)`, wait: 2500 },
  { name: 'hash jump check', eval: `JSON.stringify({top: document.getElementById('detail').scrollTop, turn3: !!document.getElementById('turn-3')})` },
  { shot: 'V16-link-jump-turn3-1920.png' },
  { name: 'console overflow 1920', eval: overflow },
];
for (const [w, h] of [[1366, 768], [768, 1024], [390, 844]]) {
  steps.push({ viewport: [w, h] }, { url: base + '#', wait: 2500 }, { name: `overflow list ${w}`, eval: overflow }, { shot: `V20-list-${w}.png` },
    { name: `open alpha ${w}`, eval: open('alpha'), wait: 1500 }, { name: `overflow convo ${w}`, eval: overflow }, { shot: `V21-conversation-${w}.png` },
    { name: `activity ${w}`, eval: `document.getElementById('activity').click()`, wait: 1800 }, { name: `overflow activity ${w}`, eval: overflow }, { shot: `V22-activity-${w}.png` },
    { name: `usage ${w}`, eval: `document.getElementById('usage').click()`, wait: 1800 }, { name: `overflow usage ${w}`, eval: overflow }, { shot: `V23-usage-${w}.png` });
}
steps.push({ viewport: [1366, 768] }, { name: 'forget token', eval: `localStorage.clear(), 1` }, { url: 'about:blank', wait: 300 }, { url: base, wait: 2000 }, { shot: 'V30-locked-no-token-1366.png' }, { name: 'locked text', eval: `document.body.innerText.slice(0,400)` },
  { url: 'about:blank', wait: 300 }, { url: base + '#' + '0'.repeat(64), wait: 2000 }, { shot: 'V31-wrong-token-1366.png' }, { name: 'wrong token text', eval: `document.body.innerText.slice(0,400)` });
writeFileSync(join(tmpdir(), 'a2a-viewer-steps.json'), JSON.stringify(steps));
console.log(steps.length);
