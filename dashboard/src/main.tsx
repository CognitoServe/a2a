import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import { createFixtureApi, SCENARIOS, type Scenario } from './fixtures/fixture-api.ts';
import './index.css';

// Stage 4.1: synthetic fixtures only; the dashboard makes no network request to an A2A server.
const requested = new URLSearchParams(window.location.search).get('state');
const initialScenario: Scenario = (SCENARIOS as readonly string[]).includes(requested ?? '') ? (requested as Scenario) : 'fixtures';
const createApi = (scenario: Scenario) => createFixtureApi({ scenario, delayMs: 150 });

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App createApi={createApi} initialScenario={initialScenario} />
    </StrictMode>,
  );
}
