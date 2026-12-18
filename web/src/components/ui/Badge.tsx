import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '@/utils/cn';
import { resolveStatusTone, type StatusDomain, type StatusTone } from './statusTone';

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps extends Omit<ComponentPropsWithRef<'span'>, 'children'> {
  tone?: Tone;
  size?: 'sm' | 'md';
  icon?: ReactNode;
  children?: ReactNode;
}

/** Small pill with a soft tone background and tone-coloured text. Always carries text. */
export function Badge({ tone = 'neutral', size = 'sm', icon, className, children, ...rest }: BadgeProps) {
  return (
    <span {...rest} className={cn('ui-badge', `ui-badge--${tone}`, `ui-badge--${size}`, className)}>
      {icon !== undefined && icon !== null ? (
        <span className="ui-badge__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children !== undefined && children !== null ? <span className="ui-badge__text">{children}</span> : null}
    </span>
  );
}

export interface StatusBadgeProps extends Omit<ComponentPropsWithRef<'span'>, 'children'> {
  status: string;
  domain?: StatusDomain;
  label?: string;
  tone?: StatusTone;
  children?: never;
}

/**
 * Status pill: `resolveStatusTone(domain, status)` picks the tone and the
 * visible label is always present, so colour is never the only signal.
 */
export function StatusBadge({
  status,
  domain = 'generic',
  label,
  tone,
  className,
  ...rest
}: StatusBadgeProps) {
  const resolvedTone = resolveStatusTone(domain, status, tone);
  return (
    <Badge
      {...rest}
      tone={resolvedTone}
      className={cn('ui-status-badge', className)}
      icon={<span className="ui-status-badge__dot" />}
    >
      {label ?? status}
    </Badge>
  );
}
