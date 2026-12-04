import { useState } from 'react';
import type { CreateSandboxResponse } from '../../../../shared/api.ts';
import { api } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import { Icon } from '../ui/Icon.tsx';
import { Masthead } from '../ui/Masthead.tsx';

export function Landing({ loggedIn }: { loggedIn: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function tryAsRohit() {
    setBusy(true);
    setError(null);
    try {
      const sb = await api<CreateSandboxResponse>('POST', '/api/sandboxes', {});
      navigate(`/login?app=${encodeURIComponent(sb.applicationNo)}&new=1`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <Masthead />
      <main className="page">
        <section className="hero">
          <p className="kicker">Scholarship form · demo</p>
          <h1>Final Submit</h1>
          <p className="lede">
            A scholarship form that tells you the truth about your submission. It reached the server exactly once, here is
            the receipt, don&apos;t submit again. Even when the network drops at 11:40 pm.
          </p>
        </section>

        <section className="card card--feature" aria-labelledby="try-title">
          <div className="persona">
            <span className="persona__avatar">
              <Icon name="user" size="lg" />
            </span>
            <h2 id="try-title">Try it as Rohit</h2>
          </div>
          <p>
            Rohit is a fictional BTech student from Sitapur. You get your own private copy of his application, with its own
            2-hour deadline. Nothing you do here affects anyone else, and nothing in it is real.
          </p>
          <div className="card__actions">
            {loggedIn ? (
              <button className="btn btn--primary" onClick={() => navigate('/apply')}>
                Continue your application
                <Icon name="arrowRight" size="sm" />
              </button>
            ) : (
              <button className="btn btn--primary" onClick={tryAsRohit} disabled={busy}>
                {busy ? 'Creating your copy…' : 'Try it as Rohit'}
                {!busy && <Icon name="arrowRight" size="sm" />}
              </button>
            )}
          </div>
          {error && (
            <p className="alert alert--error" role="alert">
              <Icon name="alertCircle" />
              <span>{error}</span>
            </p>
          )}
          <p className="muted">
            Already have an application number, or opening it on a second device?{' '}
            <a href="/login" onClick={(e) => (e.preventDefault(), navigate('/login'))}>
              Log in with it
            </a>
            .
          </p>
        </section>

        <section className="card" aria-labelledby="cafe-title">
          <h2 id="cafe-title" className="doc__title">
            <Icon name="printer" />
            <span>Are you a cyber café?</span>
          </h2>
          <p>
            Print a student&apos;s application without their password or OTP. The student approves your PC on their phone;
            you see a masked, print-only copy for 15 minutes.
          </p>
          <div className="card__actions">
            <a className="btn" href="/cafe">
              Open the café page
              <Icon name="arrowRight" size="sm" />
            </a>
          </div>
        </section>
      </main>
    </>
  );
}
