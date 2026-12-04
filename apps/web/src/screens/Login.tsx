import { useState, type FormEvent } from 'react';
import { DEVICE_LABELS, type DeviceLabel, type MeResponse, type OtpResponse } from '../../../../shared/api.ts';
import { api } from '../lib/api.ts';
import { guessDeviceLabel } from '../lib/device.ts';
import { navigate } from '../lib/router.ts';
import { Icon } from '../ui/Icon.tsx';
import { Masthead } from '../ui/Masthead.tsx';

export function Login({ initialApp, isNew, onLoggedIn }: {
  initialApp: string;
  isNew: boolean;
  onLoggedIn: (me: MeResponse) => Promise<void>;
}) {
  const [applicationNo, setApplicationNo] = useState(initialApp);
  const [device, setDevice] = useState<DeviceLabel>(guessDeviceLabel);
  const [otpInfo, setOtpInfo] = useState<OtpResponse | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendOtp(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setOtpInfo(await api<OtpResponse>('POST', '/api/auth/otp', { applicationNo }));
      setOtp('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let me: MeResponse;
    try {
      me = await api<MeResponse>('POST', '/api/auth/verify', { applicationNo, otp, deviceLabel: device });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      return;
    }
    try {
      await onLoggedIn(me);
    } catch (err) {
      // The server has logged this browser in (its cookie is set); opening the
      // application here failed. The same OTP logs this browser in again until
      // it expires (the server keeps it for this login only).
      setError(`Logged in, but this page could not open the application (${(err as Error).message.replace(/\.$/, '')}). Press Log in again: this OTP still works on this device until it expires.`);
      setBusy(false);
    }
  }

  return (
    <>
      <Masthead />
      <main className="page">
        <a className="back-link" href="/" onClick={(e) => (e.preventDefault(), navigate('/'))}>
          <Icon name="arrowLeft" size="sm" />
          Back to the start
        </a>
        <h1>Log in</h1>
        {isNew && (
          <p className="note" role="status">
            <Icon name="checkCircle" className="note__icon" />
            <span className="note__text">
              Your private copy is ready. Application number <strong className="mono">{applicationNo}</strong>. Note it: you
              use it to open this application on another device.
            </span>
          </p>
        )}

        <form className="card" onSubmit={sendOtp} aria-labelledby="login-step-1">
          <h2 id="login-step-1" className="step-title">
            <span className="step-title__kicker">Step 1 of 2</span> Your application
          </h2>
          <label className="field">
            <span className="field__label">Application number</span>
            <input
              className="input mono"
              value={applicationNo}
              onChange={(e) => setApplicationNo(e.target.value.toUpperCase())}
              placeholder="FS-7K2M-9QXD"
              autoComplete="off"
              required
            />
          </label>
          <label className="field">
            <span className="field__label">This device is my</span>
            <select className="input" value={device} onChange={(e) => setDevice(e.target.value as DeviceLabel)}>
              {DEVICE_LABELS.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
            <span className="field__hint">Shown on receipts and in the log, like "Submitted from Phone".</span>
          </label>
          <div className="card__actions">
            <button className={`btn${otpInfo ? '' : ' btn--primary'}`} type="submit" disabled={busy || !applicationNo}>
              <Icon name="send" size="sm" />
              {otpInfo ? 'Send a new OTP' : 'Send OTP'}
            </button>
          </div>
        </form>

        {otpInfo && (
          <form className="card" onSubmit={verify} aria-labelledby="login-step-2">
            <h2 id="login-step-2" className="step-title">
              <span className="step-title__kicker">Step 2 of 2</span> Enter the OTP
            </h2>
            {otpInfo.demoOtp && (
              <div className="demo-otp" role="status">
                <span className="tag">Demo — no SMS is sent</span>
                <p className="demo-otp__row">
                  <span>
                    OTP for {otpInfo.maskedMobile}: <strong className="mono otp">{otpInfo.demoOtp}</strong>
                  </span>
                  <button type="button" className="btn btn--small" onClick={() => setOtp(otpInfo.demoOtp ?? '')}>
                    Use it
                  </button>
                </p>
              </div>
            )}
            <label className="field">
              <span className="field__label">6-digit OTP</span>
              <input
                className="input mono input--code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                required
              />
            </label>
            <div className="card__actions">
              <button className="btn btn--primary btn--block" type="submit" disabled={busy || otp.length !== 6}>
                {busy ? 'Logging in…' : 'Log in'}
              </button>
            </div>
          </form>
        )}

        {error && (
          <p className="alert alert--error" role="alert">
            <Icon name="alertCircle" />
            <span>{error}</span>
          </p>
        )}
      </main>
    </>
  );
}
