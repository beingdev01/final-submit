import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Root } from './Root.tsx';
import { registerServiceWorker } from './sw/register.ts';
import './styles/tokens.css';
import './styles/base.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root missing from index.html');

// Restore scroll to a field ourselves; a pixel offset from another screen size is wrong.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

registerServiceWorker();
