import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import { loadPayload } from './lib/data.js';

const root = createRoot(document.getElementById('root') as HTMLElement);

loadPayload()
  .then((payload) => {
    root.render(
      <StrictMode>
        <App initial={payload} />
      </StrictMode>,
    );
  })
  .catch((error: unknown) => {
    root.render(
      <div className="empty" style={{ padding: '2rem' }}>
        <h2 style={{ marginTop: 0 }}>Não foi possível abrir o modelo</h2>
        <p>{error instanceof Error ? error.message : String(error)}</p>
      </div>,
    );
  });
