import { SCENARIOS, type Scenario } from '../fixtures/fixture-api.ts';

const SCENARIO_LABEL: Readonly<Record<Scenario, string>> = {
  fixtures: 'Synthetic sessions',
  loading: 'Loading',
  empty: 'No sessions',
  disconnected: 'Disconnected',
  error: 'Server error',
};

export function Sidebar({ scenario, onScenario }: { scenario: Scenario; onScenario: (scenario: Scenario) => void }) {
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
      <div className="px-4 py-4">
        <div className="text-base font-semibold tracking-tight text-zinc-100">A2A</div>
        <div className="text-xs text-zinc-500">Agent control plane</div>
      </div>
      <nav aria-label="Main" className="px-2">
        <a href="#sessions" aria-current="page" className="block rounded-md bg-zinc-800/70 px-2.5 py-1.5 text-sm font-medium text-zinc-100">
          Sessions
        </a>
      </nav>
      <div className="mt-auto space-y-3 border-t border-zinc-800 px-4 py-4 text-xs">
        <div>
          <div className="text-zinc-500">Data source</div>
          <div className="text-zinc-300">Synthetic fixtures</div>
          <div className="text-zinc-500">Not connected to a server</div>
        </div>
        <label className="block">
          <span className="text-zinc-500">Preview state</span>
          <select
            value={scenario}
            onChange={(e) => onScenario(e.target.value as Scenario)}
            className="mt-1 block w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200"
          >
            {SCENARIOS.map((s) => (
              <option key={s} value={s}>
                {SCENARIO_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </aside>
  );
}
