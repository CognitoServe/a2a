/**
 * The A2A app around this page, if there is one (D-094). It starts and stops monitoring and connects agents; this page asks
 * it by name for one of its fixed actions. In an ordinary browser there is no app, and those controls say so.
 */

const app = (window as any).__TAURI__?.core;
export const inApp = app !== undefined;
export const ask = (command: string, args?: Record<string, unknown>): Promise<any> => app.invoke(command, args);
export const act = (name: string) => ask('action', { name });
export const sleep = (ms: number) => new Promise((done) => { setTimeout(done, ms); });

let trying = false;
/** Opens this page again: A2A was restarted, or opened the history anew, so the page's key is old. Else the start page. */
export async function reconnect(seconds = 20) {
  if (!inApp || trying) return;
  trying = true;
  for (let i = 0; i < seconds * 2; i++) {
    // This page ends when the new one takes its place; while it is still here, it asks again.
    await sleep(await ask('open_dashboard').then(() => 3000, () => 500));
  }
  trying = false;
  await ask('open_home');
}
