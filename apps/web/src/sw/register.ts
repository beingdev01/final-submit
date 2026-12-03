// Registers /sw.js (production builds only) and tracks whether a new version
// is waiting. The page decides when to switch: never during a Final Submit.
import { useSyncExternalStore } from 'react';

export interface SwState {
  updateReady: boolean;
  /** Cache name of the controlling worker, e.g. "fs-shell-7b6d929". */
  cache: string | null;
}

let state: SwState = { updateReady: false, cache: null };
const listeners = new Set<() => void>();
let registration: ServiceWorkerRegistration | null = null;
let reloadAsked = false;

function set(patch: Partial<SwState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function askVersion(sw: ServiceWorker | null): void {
  if (!sw) return;
  const ch = new MessageChannel();
  ch.port1.onmessage = (e: MessageEvent<{ cache?: string }>) => set({ cache: e.data.cache ?? null });
  sw.postMessage({ type: 'VERSION' }, [ch.port2]);
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  const watch = (reg: ServiceWorkerRegistration) => {
    const check = () => {
      // Only an UPDATE waits behind a controlling worker; the first install doesn't.
      if (reg.waiting && sw.controller) set({ updateReady: true });
    };
    check();
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed') check();
      });
    });
  };
  sw.addEventListener('controllerchange', () => {
    askVersion(sw.controller);
    if (reloadAsked) location.reload();
  });
  askVersion(sw.controller);
  const go = () =>
    sw.register('/sw.js').then(
      (reg) => {
        registration = reg;
        watch(reg);
      },
      () => {
        // No service worker (private mode, old browser): the app still works online.
      },
    );
  if (document.readyState === 'complete') void go();
  else window.addEventListener('load', () => void go(), { once: true });
}

/** The user clicked "Reload": let the waiting worker take over, then reload. */
export function applyUpdate(): void {
  const waiting = registration?.waiting;
  if (!waiting) {
    location.reload();
    return;
  }
  reloadAsked = true;
  waiting.postMessage({ type: 'SKIP_WAITING' });
}

export function useSwState(): SwState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
