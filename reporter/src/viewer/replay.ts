/** Replay (D-079): the recorded events of a session, one after another. It shows what was observed and runs nothing. */

import { button, clock, dialog, el, facts, select, span } from './dom.js';

const STEP_MS = 700;

export function openReplay(title: string, turns: any[], events: any[], label: Record<string, string>) {
  if (!events.length) { dialog('Replay', el('p', null, 'No events of this session are kept.')); return; }
  let at = 0; let timer: ReturnType<typeof setInterval> | undefined;
  const slider = el('input', 'scrub'); slider.type = 'range'; slider.min = '0'; slider.max = String(events.length - 1); slider.value = '0'; slider.setAttribute('aria-label', 'Moment in the session');
  const now = el('div', 'replaynow'); now.setAttribute('aria-live', 'off'); const list = el('ol', 'tl replay'); const state = el('div');
  const speed = select([['1', 'Normal'], ['3', 'Fast'], ['10', 'Very fast']], '1'); speed.setAttribute('aria-label', 'Speed');
  const failure = (e) => e.type.includes('failure');
  const text = (e) => (label[e.type] || e.type) + (e.activity ? ' · ' + e.activity : '');

  const draw = () => {
    const e = events[at]; const past = events.slice(0, at + 1); const count = (f: (x) => boolean) => String(past.filter(f).length);
    slider.value = String(at); slider.setAttribute('aria-valuetext', clock(e.at) + ', ' + text(e));
    now.replaceChildren(el('time', null, clock(e.at)), el('strong', failure(e) ? 'fail' : null, text(e)), el('span', 'muted small', 'Event ' + (at + 1) + ' of ' + events.length));
    const turn = turns.filter((t) => (t.prompt_at || t.response_at || '') <= e.at).at(-1);
    state.replaceChildren(facts([
      ['Working on', turn && turn.prompt ? (turn.prompt.length > 240 ? turn.prompt.slice(0, 240) + '…' : turn.prompt) : null],
      ['Since the first event', span(Date.parse(e.at) - Date.parse(events[0].at))],
      ['Until then', 'prompts ' + count((x) => x.type === 'prompt_submit') + ', ' + 'tool events ' + count((x) => x.type.startsWith('tool_use')) + ', failures ' + count(failure)],
    ]));
    list.replaceChildren(...events.slice(Math.max(0, at - 4), at + 4).map((x) => { const li = el('li', x === e ? 'now' : events.indexOf(x) > at ? 'later' : ''); li.append(el('time', null, clock(x.at)), el('span', failure(x) ? 'fail' : null, text(x))); return li; }));
  };
  const stop = () => { clearInterval(timer); timer = undefined; play.textContent = 'Play'; };
  const go = (to: number) => { at = Math.max(0, Math.min(events.length - 1, to)); draw(); };
  const start = () => { if (at === events.length - 1) at = 0; play.textContent = 'Pause'; timer = setInterval(() => { if (at >= events.length - 1) stop(); else go(at + 1); }, STEP_MS / Number(speed.value)); };
  const play = button('Play', () => (timer ? stop() : start()), 'primary');
  speed.onchange = () => { if (timer) { stop(); start(); } };
  slider.oninput = () => { stop(); go(Number(slider.value)); };
  const bar = el('div', 'replaybar'); bar.append(play, button('Back', () => { stop(); go(at - 1); }), button('Next', () => { stop(); go(at + 1); }), speed);
  const d = dialog('Replay: ' + title, now, slider, bar, state, list, el('p', 'muted small', 'Every step is one recorded event; the time between events is skipped. The agent is not running, and nothing is sent to it.'));
  d.addEventListener('close', stop);
  draw();
}
