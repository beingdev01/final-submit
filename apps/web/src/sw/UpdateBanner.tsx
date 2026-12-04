import type { SubmitView } from '../submit/flow.ts';
import { Icon } from '../ui/Icon.tsx';
import { applyUpdate, useSwState } from './register.ts';

/** "A new version is ready", but never while a Final Submit is in flight:
 * reloading then would interrupt the one request that must not be cut. */
export function UpdateBanner({ submitPhase }: { submitPhase: SubmitView['phase'] }) {
  const { updateReady } = useSwState();
  if (!updateReady || submitPhase === 'sending' || submitPhase === 'checking') return null;
  return (
    <div className="banner banner--update" role="status">
      <Icon name="info" size="sm" />
      <span>A new version of Final Submit is ready.</span>{' '}
      <button type="button" className="btn btn--small" onClick={applyUpdate}>
        Reload
      </button>
    </div>
  );
}
