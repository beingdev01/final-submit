import { useState, type FormEvent } from 'react';
import { DEVICE_LABELS, type DeviceLabel, type MeResponse, type OtpResponse } from '../../../../shared/api.ts';
import { api } from '../lib/api.ts';
import { guessDeviceLabel } from '../lib/device.ts';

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
    try {
      const me = await api<MeResponse>('POST', '/api/auth/verify', { applicationNo, otp, deviceLabel: device });
      await onLoggedIn(me);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <h1>Log in</h1>
      {isNew && (
        <p className="note">
          Your private copy is ready. Application number <strong className="mono">{applicationNo}</strong>. Note it: you
          use it to open this application on another device.
        </p>
      )}

      <form className="card stack" onSubmit={sendOtp}>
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
        <button className="btn" type="submit" disabled={busy || !applicationNo}>
          {otpInfo ? 'Send a new OTP' : 'Send OTP'}
        </button>
      </form>

      {otpInfo && (
        <form className="card stack" onSubmit={verify}>
          {otpInfo.demoOtp && (
            <div className="demo-otp" role="status">
              <span className="tag">Demo — no SMS is sent</span>
              <p>
                OTP for {otpInfo.maskedMobile}: <strong className="mono otp">{otpInfo.demoOtp}</strong>{' '}
                <button type="button" className="btn btn--small" onClick={() => setOtp(otpInfo.demoOtp ?? '')}>
                  Use it
                </button>
              </p>
            </div>
          )}
          <label className="field">
            <span className="field__label">6-digit OTP</span>
            <input
              className="input mono"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
              required
            />
          </label>
          <button className="btn btn--primary" type="submit" disabled={busy || otp.length !== 6}>
            {busy ? 'Logging in…' : 'Log in'}
          </button>
        </form>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
