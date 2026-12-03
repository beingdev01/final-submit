import { useEffect } from 'react';
import type { StepNo } from '../../../shared/form.ts';
import { navigate, useLocation } from './lib/router.ts';
import { Apply } from './screens/Apply.tsx';
import { Landing } from './screens/Landing.tsx';
import { Login } from './screens/Login.tsx';
import { useController } from './state/controller.ts';

export function App() {
  const c = useController();
  const { path, query } = useLocation();
  const { boot } = c.state;

  const stepMatch = /^\/apply(?:\/([1-6]))?\/?$/.exec(path);

  // Route guards.
  useEffect(() => {
    if (boot === 'anon' && stepMatch) navigate('/login', { replace: true });
    if (boot === 'ready' && stepMatch && !stepMatch[1]) navigate(`/apply/${c.state.app?.currentStep ?? 1}`, { replace: true });
  }, [boot, stepMatch, c.state.app?.currentStep]);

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

  if (path === '/login') {
    return (
      <Login
        initialApp={query.get('app') ?? c.state.me?.applicationNo ?? ''}
        isNew={query.get('new') === '1'}
        onLoggedIn={async (me) => {
          const { app, draftStep } = await c.actions.enter(me);
          navigate(`/apply/${draftStep ?? app.currentStep}`, { replace: true });
        }}
      />
    );
  }

  if (stepMatch) {
    if (boot !== 'ready' || !stepMatch[1]) return null;
    return <Apply c={c} step={Number(stepMatch[1]) as StepNo} />;
  }

  if (path === '/') return <Landing loggedIn={boot === 'ready'} />;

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
