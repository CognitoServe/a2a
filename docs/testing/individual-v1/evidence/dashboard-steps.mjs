// Builds dashboard screenshot steps for cdp-shot.mjs. Reads the local TEST login from the gitignored .a2a-test-login.txt
// and writes the steps (which hold it) to a temp file that the caller deletes after the run. Prints nothing secret.
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const text = readFileSync(new URL('../../../../.a2a-test-login.txt', import.meta.url), 'utf8');
const login = /login:\s*(\S+)/i.exec(text)[1];
const password = /password:\s*(\S+)/i.exec(text)[1];
const prefix = process.argv[2] ?? 'D';
const base = 'https://localhost:8443/';
const views = ['Overview', 'Live agents', 'Activity history', 'Personal history', 'Devices and connections', 'Settings'];
const click = (label) => `(()=>{const b=[...document.querySelectorAll('button,a')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(label)}));if(b){b.click();return 'clicked'}return 'missing'})()`;
const overflow = `document.documentElement.scrollWidth > innerWidth ? 'horizontal overflow ' + document.documentElement.scrollWidth + '>' + innerWidth : 'no overflow'`;
const steps = [{ viewport: [1920, 1080] }, { url: base, wait: 2500 }, { shot: `${prefix}00-signin-1920.png` },
  { name: 'login', eval: `fetch('/api/v1/auth/login',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-a2a':'1'},body:JSON.stringify({login:${JSON.stringify(login)},password:${JSON.stringify(password)}})}).then(r=>r.status)` },
  { url: base, wait: 3000 }];
views.forEach((v, i) => steps.push({ name: `view ${v}`, eval: click(v), wait: 2500 }, { name: `overflow ${v}`, eval: overflow }, { shot: `${prefix}${String(i + 1).padStart(2, '0')}-${v.toLowerCase().replace(/ /g, '-')}-1920.png` }, { name: `text ${v}`, eval: `document.querySelector('main')?.innerText.length ?? document.body.innerText.length` }));
for (const [w, h] of [[1366, 768], [768, 1024], [390, 844]]) {
  steps.push({ viewport: [w, h] }, { url: base, wait: 3000 });
  for (const v of ['Overview', 'Live agents', 'Devices and connections']) steps.push({ name: `view ${v} ${w}`, eval: click(v), wait: 2000 }, { name: `overflow ${v} ${w}`, eval: overflow }, { shot: `${prefix}2x-${v.toLowerCase().replace(/ /g, '-')}-${w}.png` });
}
steps.push({ name: 'keyboard tab order', eval: `(()=>{const f=[...document.querySelectorAll('a,button,input,select,textarea,[tabindex]')].filter(e=>!e.disabled&&e.tabIndex>=0);return f.length+' focusable; unlabeled buttons: '+f.filter(e=>e.tagName==='BUTTON'&&!e.textContent.trim()&&!e.getAttribute('aria-label')).length})()` });
writeFileSync(join(tmpdir(), 'a2a-dash-steps.json'), JSON.stringify(steps));
console.log(steps.length);
