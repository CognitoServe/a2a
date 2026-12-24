/** Devices and connections: each of the reader's computers, whether it is in contact, and whether each agent there is connected (D-048, D-056). */

import { useState } from 'react';

import { PROVIDER_KEY, PROVIDERS, type DeviceHealth, type Provider } from '../api/types.ts';
import type { Loadable } from '../data.ts';
import { elapsedSince, PROVIDER_LABEL } from '../format.ts';
import { agentConnection, type ConnectionTone } from '../views-connections.ts';
import { CONTACT_MS } from '../views-contact.ts';
import { COUNTS_FRESH_MS } from '../views.ts';
import { FailureNotice, Notice } from './Notice.tsx';
import { ProviderBadge } from './ProviderBadge.tsx';
import { CAUTION, Icon } from './ui.tsx';

/** The same colours as session states: green is fine, amber needs a person, violet is out of contact. */
const TONE: Readonly<Record<ConnectionTone, string>> = {
  connected: 'bg-turn/10 text-turn',
  ready: 'bg-idle/10 text-idle',
  action: 'bg-approval/16 font-semibold text-approval',
  offline: 'bg-lost/10 text-lost',
  absent: 'text-ended',
};

function ConnectionChip({ tone, label }: { tone: ConnectionTone; label: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-2 rounded-full px-2.5 py-0.5 text-meta font-medium whitespace-nowrap ${TONE[tone]}`}>
      <span aria-hidden="true" className={`size-2 rounded-full ${tone === 'absent' || tone === 'offline' ? 'border-[1.5px] border-current' : 'bg-current'}`} />
      <span>{label}</span>
    </span>
  );
}

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2.5 flex items-center gap-2 rounded-control border border-line bg-canvas py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 truncate font-mono text-meta text-body" title={command}>
        {command}
      </code>
      <button
        type="button"
        className="btn min-h-7 px-2.5 text-meta"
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

function Figure({ value, label }: { value: number | string; label: string }) {
  return (
    <span className="block w-16 text-right">
      <span className="block text-title font-semibold text-ink tabular-nums">{value}</span>
      <span className="block text-meta text-faint">{label}</span>
    </span>
  );
}

function AgentRow({ device, provider, now }: { device: DeviceHealth; provider: Provider; now: number }) {
  const state = agentConnection(device, provider, now);
  const counted = device.processes_at !== null && now - Date.parse(device.processes_at) <= COUNTS_FRESH_MS;
  const processes = counted ? (device[`${PROVIDER_KEY[provider]}_processes`] ?? null) : null;
  const monitored = device[`${PROVIDER_KEY[provider]}_monitored`] ?? 0;
  // One Antigravity program serves many conversations, so its count says nothing about any one of them.
  const orphans = processes === null || provider === 'antigravity' ? 0 : monitored - processes;
  return (
    <li className="flex items-start gap-3 px-5 py-4">
      <ProviderBadge provider={provider} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="text-title font-semibold text-ink">{PROVIDER_LABEL[provider]}</span>
              <ConnectionChip tone={state.tone} label={state.label} />
            </div>
            <p className="mt-1 text-base text-pretty text-muted">{state.detail}</p>
          </div>
          {state.tone !== 'absent' && (
            <div className="flex shrink-0 gap-2" title={processes === null ? 'The process count is not available right now.' : undefined}>
              <Figure value={processes ?? '–'} label="running" />
              <Figure value={monitored} label="monitored" />
            </div>
          )}
        </div>
        {state.steps !== undefined && (
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-base text-body marker:text-faint">
            {state.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}
        {state.command !== undefined && <CopyCommand command={state.command} />}
        {orphans > 0 && (
          <p className={`mt-2.5 ${CAUTION}`}>
            {orphans} monitored {orphans === 1 ? 'session has' : 'sessions have'} no running process: closed without reporting an end
            {provider === 'claude-code' ? ' before A2A could see its process' : ''}.
          </p>
        )}
      </div>
    </li>
  );
}

export function DevicesView({ devices, now }: { devices: Loadable<readonly DeviceHealth[]>; now: number }) {
  if (devices.state === 'loading') return <Notice title="Loading devices…" />;
  if (devices.state === 'failed') return <FailureNotice failure={devices.failure} />;
  if (devices.value.length === 0) {
    return <Notice title="No devices yet" detail="A device appears once its reporter has contacted the server. Install the A2A app on your computer and choose With a team." />;
  }
  return (
    <div className="space-y-5">
      <ul aria-label="Devices" className="grid grid-cols-1 items-start gap-4 2xl:grid-cols-2">
        {devices.value.map((d) => {
          const contact = d.last_seen_at !== null && now - Date.parse(d.last_seen_at) < CONTACT_MS;
          return (
            <li key={d.reporter_id} aria-label={`Device ${d.device ?? 'this computer'}`} className="panel">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-5 py-3.5">
                <Icon name="devices" className="text-muted" />
                <h2 className="text-title font-semibold text-ink">{d.device ?? 'This computer'}</h2>
                <span className="ml-auto text-meta text-faint tabular-nums">Last contact {d.last_seen_at === null ? 'never' : `${elapsedSince(d.last_seen_at, now)} ago`}</span>
                <ConnectionChip tone={contact ? 'connected' : 'offline'} label={contact ? 'In contact' : 'Not heard from'} />
              </div>
              <ul className="divide-y divide-line">
                {PROVIDERS.map((provider) => (
                  <AgentRow key={provider} device={d} provider={provider} now={now} />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <p className="text-base text-muted">To add another computer, install the A2A app on it and choose With a team.</p>
      <details className="max-w-3xl text-base text-muted">
        <summary className="w-fit rounded-sm hover:text-body">What running and monitored mean</summary>
        <p className="mt-2 text-pretty">
          <strong className="font-semibold text-body">Running</strong> counts every agent program on the device, monitored or not, once a minute. <strong className="font-semibold text-body">Monitored</strong> counts its sessions that
          report through A2A and are not Ended. They differ when agents run without hooks, or when a session was closed without reporting its end. Events made while a reporter is stopped are lost. The A2A app on the device shows its
          connections and lost events.
        </p>
      </details>
    </div>
  );
}
