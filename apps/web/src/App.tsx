import { useEffect } from 'react';
import type { StepNo } from '../../../shared/form.ts';
import { PairPage } from './handoff/PairPage.tsx';
import { navigate, useLocation } from './lib/router.ts';
import { Apply } from './screens/Apply.tsx';
import { Landing } from './screens/Landing.tsx';
import { Login } from './screens/Login.tsx';
import { useController } from './state/controller.ts';
import { UpdateBanner } from './sw/UpdateBanner.tsx';

/** Only same-app paths may be a post-login destination. */
function safeNext(raw: string | null): string | null {
  return raw && /^\/(apply(\/[1-6])?|pair(\/\d{6})?)$/.test(raw) ? raw : null;
}

export function App() {
  const c = useController();
  const { path, query } = useLocation();
  const { boot } = c.state;

  const stepMatch = /^\/apply(?:\/([1-6]))?\/?$/.exec(path);
  const pairMatch = /^\/pair(?:\/(\d{6}))?\/?$/.exec(path);

  // Route guards.
  useEffect(() => {
    if (boot === 'anon' && (stepMatch || pairMatch)) navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true });
    // /apply alone: back to where this device last was (or the server's step).
    if (boot === 'ready' && stepMatch && !stepMatch[1]) navigate(`/apply/${c.state.screen.step || c.state.app?.currentStep || 1}`, { replace: true });
  }, [boot, stepMatch, pairMatch, path, c.state.screen.step, c.state.app?.currentStep]);

  if (boot === 'loading') {
    return (
      <main className="page">
        <p role="status">Loading…</p>
      </main>
    );
  }
  if (boot === 'error') {
    return (
      <main className="page">
        <h1>Final Submit</h1>
        <p className="error" role="alert">
          Could not reach the server: {c.state.bootError}
        </p>
        <button className="btn" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    );
  }

  const banner = <UpdateBanner submitPhase={c.state.submit.phase} />;

  if (path === '/login') {
    return (
      <>
        {banner}
        <Login
          initialApp={query.get('app') ?? c.state.me?.applicationNo ?? ''}
          isNew={query.get('new') === '1'}
          onLoggedIn={async (me) => {
            const { app, draftStep } = await c.actions.enter(me);
            navigate(safeNext(query.get('next')) ?? `/apply/${draftStep ?? app.currentStep}`, { replace: true });
          }}
        />
      </>
    );
  }

  if (stepMatch) {
    if (boot !== 'ready' || !stepMatch[1]) return null;
    return (
      <>
        {banner}
        <Apply c={c} step={Number(stepMatch[1]) as StepNo} />
      </>
    );
  }

  if (pairMatch) {
    if (boot !== 'ready') return null;
    return (
      <>
        {banner}
        <PairPage c={c} code={pairMatch[1] ?? null} />
      </>
    );
  }

  if (path === '/') {
    return (
      <>
        {banner}
        <Landing loggedIn={boot === 'ready'} />
      </>
    );
  }

  return (
    <main className="page">
      <h1>Page not found</h1>
      <p>
        <a href="/" onClick={(e) => (e.preventDefault(), navigate('/'))}>
          Go to the start
        </a>
      </p>
    </main>
  );
}
