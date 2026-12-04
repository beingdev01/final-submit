import type { ReactNode } from 'react';
import { Icon } from './Icon.tsx';

/** The blue band at the top of every student page (dark on the café PC). */
export function Masthead({ sub = 'Scholarship application', cafe = false, children }: {
  sub?: string;
  cafe?: boolean;
  children?: ReactNode;
}) {
  return (
    <header className={`masthead${cafe ? ' masthead--cafe' : ''}`}>
      <div className="masthead__inner">
        <span className="brand">
          <span className="brand__mark">
            <Icon name={cafe ? 'printer' : 'check'} size="md" />
          </span>
          <span className="brand__name">Final Submit</span>
          <span className="brand__sub">{sub}</span>
        </span>
        {children && <div className="masthead__actions">{children}</div>}
      </div>
    </header>
  );
}
