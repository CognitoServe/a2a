// One reporter of a given build in its own process; answers {cmd} messages with its own CPU, memory and longest pause.
import { join } from 'node:path'; import { pathToFileURL } from 'node:url'; import { monitorEventLoopDelay } from 'node:perf_hooks';
const [dist, root] = process.argv.slice(2); const src = (f) => import(pathToFileURL(join(dist, f)).href);
const { startReporter } = await src('reporter.js'); const { requestPersonal } = await src('reporter-client.js');
const protector = { protect: async (raw) => Buffer.from(raw).reverse().toString('base64'), unprotect: async (t) => Buffer.from(t, 'base64').reverse() };
const s = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0 }); if (!s.ok) { process.send({ error: 'not started' }); process.exit(1); }
let status; for (let i = 0; i < 400; i++) { const a = await requestPersonal('status', { root }); if (a.ok && a.status.usage_port) { status = a.status; break; } await new Promise((r) => setTimeout(r, 25)); }
const loop = monitorEventLoopDelay({ resolution: 5 }); loop.enable(); let peak = 0, cpu = process.cpuUsage(), t = performance.now(); setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 50).unref();
process.on('disconnect', () => process.exit(0)); // the measuring script is gone
process.on('message', async (m) => { if (m === 'close') { await s.reporter.close(); process.exit(0); } const c = process.cpuUsage(cpu), ms = performance.now() - t; process.send({ cpuMs: Math.round((c.user + c.system) / 1000), wallMs: Math.round(ms), rssMB: Math.round(process.memoryUsage.rss() / 1e6), peakMB: Math.round(Math.max(peak, process.memoryUsage.rss()) / 1e6), pauseMs: Math.round(loop.max / 1e6) }); loop.reset(); peak = 0; cpu = process.cpuUsage(); t = performance.now(); });
process.send({ ready: true, status });
