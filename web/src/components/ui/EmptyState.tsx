import type { ReactNode } from 'react';
import { Inbox } from '@/icons';
import { cn } from '@/utils/cn';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

/** Empty-list / empty-view placeholder: explains the state and can offer one action. */
export function EmptyState({ icon, title, description, action, compact = false, className }: EmptyStateProps) {
  return (
    <div className={cn('ui-empty', compact && 'ui-empty--compact', className)}>
      <div className="ui-empty__content">
        <span className="ui-empty__icon" aria-hidden="true">
          {icon ?? <Inbox />}
        </span>
        <p className="ui-empty__title">{title}</p>
        {description !== undefined && description !== null && description !== '' ? (
          <p className="ui-empty__description">{description}</p>
        ) : null}
        {action !== undefined && action !== null ? <div className="ui-empty__action">{action}</div> : null}
      </div>
    </div>
  );
}
