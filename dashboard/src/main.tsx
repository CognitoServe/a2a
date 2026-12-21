import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { createAuthApi } from './api/auth.ts';
import { createHttpApi } from './api/http-api.ts';
import { Root } from './Root.tsx';
import './index.css';

// Same-origin API calls: through the local dashboard proxy, which holds the development token (Stage 4.2), or in
// team mode to the A2A server itself, with the browser's login-session cookie (D-037 step 7c).
const api = createHttpApi();
const auth = createAuthApi();

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <Root api={api} auth={auth} />
    </StrictMode>,
  );
}
