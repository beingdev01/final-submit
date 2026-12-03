import type { DeviceLabel } from '../../../../shared/api.ts';

/** A first guess for "which device is this?"; the user can change it at login. */
export function guessDeviceLabel(): DeviceLabel {
  const ua = navigator.userAgent;
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'Tablet';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'Phone';
  return 'Laptop';
}
