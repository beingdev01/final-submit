import { Suspense, lazy } from 'react';
import { App } from './App.tsx';

// The café PC's page is a separate, small app: no student session, no
// IndexedDB, and the QR library loads only there.
const CafeApp = lazy(() => import('./cafe/CafeApp.tsx').then((m) => ({ default: m.CafeApp })));

export function Root() {
  if (/^\/cafe\/?$/.test(location.pathname)) {
    return (
      <Suspense
        fallback={
          <p className="page" role="status">
            Loading…
          </p>
        }
      >
        <CafeApp />
      </Suspense>
    );
  }
  return <App />;
}
