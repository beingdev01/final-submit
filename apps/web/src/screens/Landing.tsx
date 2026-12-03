import { useState } from 'react';
import type { CreateSandboxResponse } from '../../../../shared/api.ts';
import { api } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';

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
    <main className="page">
      <h1>Final Submit</h1>
      <p className="lede">
        A scholarship form that tells you the truth about your submission. It reached the server exactly once, here is
        the receipt, don&apos;t submit again. Even when the network drops at 11:40 pm.
      </p>

      <section className="card">
        <h2>Try it as Rohit</h2>
        <p>
          Rohit is a fictional BTech student from Sitapur. You get your own private copy of his application, with its
          own 2-hour deadline. Nothing you do here affects anyone else, and nothing in it is real.
        </p>
        {loggedIn ? (
          <button className="btn btn--primary" onClick={() => navigate('/apply')}>
            Continue your application
          </button>
        ) : (
          <button className="btn btn--primary" onClick={tryAsRohit} disabled={busy}>
            {busy ? 'Creating your copy…' : 'Try it as Rohit'}
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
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

      <section className="card">
        <h2>Are you a cyber café?</h2>
        <p>
          Print a student&apos;s application without their password or OTP. The student approves your PC on their phone;
          you see a masked, print-only copy for 15 minutes.
        </p>
        <a className="btn" href="/cafe">
          Open the café page
        </a>
      </section>
    </main>
  );
}
