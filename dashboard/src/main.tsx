import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { createHttpApi } from './api/http-api.ts';
import { App } from './App.tsx';
import './index.css';

// Same-origin API calls through the local dashboard proxy, which holds the development token (Stage 4.2).
const api = createHttpApi();

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App api={api} />
    </StrictMode>,
  );
}
