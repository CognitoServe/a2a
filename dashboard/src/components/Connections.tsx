import { useState } from 'react';

import type { DeviceHealth, Provider } from '../api/types.ts';
import type { Loadable } from '../data.ts';
import { agentConnection, type ConnectionTone } from '../views-connections.ts';
import { FailureNotice } from './Notice.tsx';
import { ProviderBadge } from './ProviderBadge.tsx';

const TONE: Readonly<Record<ConnectionTone, { dot: string; text: string }>> = {
  connected: { dot: 'bg-emerald-400', text: 'text-emerald-300' },
  ready: { dot: 'bg-cyan-400', text: 'text-cyan-300' },
  action: { dot: 'bg-amber-400', text: 'text-amber-200' },
  offline: { dot: 'bg-red-400', text: 'text-red-300' },
  absent: { dot: 'bg-zinc-600', text: 'text-zinc-400' },
};

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2 rounded-md border border-zinc-700 bg-zinc-950/70 px-3 py-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-cyan-100" title={command}>
        {command}
      </code>
      <button
        type="button"
        className="shrink-0 rounded border border-zinc-600 px-2 py-0.5 text-xs text-zinc-200 hover:border-cyan-300/60"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function AgentRow({ device, provider, now }: { device: DeviceHealth; provider: Provider; now: number }) {
  const state = agentConnection(device, provider, now);
  const tone = TONE[state.tone];
  return (
    <li className="flex items-start gap-3 py-3">
      <ProviderBadge provider={provider} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3">
          <span className="font-medium text-zinc-100">{provider === 'codex' ? 'Codex' : 'Claude Code'}</span>
          <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${tone.text}`}>
            <span className={`size-2 rounded-full ${tone.dot}`} aria-hidden="true" />
            {state.label}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-zinc-400">{state.detail}</p>
        {state.steps !== undefined && (
          <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-xs text-zinc-300">
            {state.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}
        {state.command !== undefined && <CopyCommand command={state.command} />}
      </div>
    </li>
  );
}

/** Settings > Connections (D-056): for each of the reader's computers, whether Claude Code and Codex are connected. */
export function Connections({ devices, now, addComputer }: { devices: Loadable<readonly DeviceHealth[]>; now: number; addComputer?: string }) {
  return (
    <section aria-labelledby="connections-heading" className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
      <h2 id="connections-heading" className="text-xs font-semibold tracking-[0.12em] text-zinc-400 uppercase">
        Connections
      </h2>
      <p className="mt-1 text-xs text-zinc-500">Whether A2A sees each agent on your computers. Updated every minute.</p>
      {devices.state === 'loading' && <p className="mt-3 text-zinc-500">Checking your computers…</p>}
      {devices.state === 'failed' && <FailureNotice failure={devices.failure} />}
      {devices.state === 'ready' && devices.value.length === 0 && (
        <p className="mt-3 text-zinc-400">No computer is connected yet. {addComputer ?? 'Add one below with "Enroll a device".'}</p>
      )}
      {devices.state === 'ready' &&
        devices.value.map((device) => (
          <div key={device.reporter_id} className="mt-3 rounded-md border border-zinc-800 px-3">
            <div className="border-b border-zinc-800 py-2 text-sm font-semibold text-zinc-200">{device.device ?? 'This computer'}</div>
            <ul className="divide-y divide-zinc-800/70">
              <AgentRow device={device} provider="claude-code" now={now} />
              <AgentRow device={device} provider="codex" now={now} />
            </ul>
          </div>
        ))}
      {devices.state === 'ready' && devices.value.length > 0 && (
        <p className="mt-3 text-xs text-zinc-500">Another computer: use &quot;Enroll a device&quot; under Account and team; its command connects everything there.</p>
      )}
    </section>
  );
}
