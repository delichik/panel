import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';
import './page.css';

export interface PageProps {
  children: ReactNode;
  className?: string;
  /** Constrain the page column. Forms never exceed the 800px contract width. */
  width?: 'full' | 'narrow' | 'form';
}

/**
 * Outermost page frame. Fills the area below the global header on desktop and
 * keeps scrolling inside `PageBody` (or deeper list / table viewports).
 */
export function Page({ children, className, width = 'full' }: PageProps) {
  return (
    <div
      className={cn('page', width === 'narrow' && 'page--narrow', width === 'form' && 'page--form', className)}
      data-page-frame
    >
      {children}
    </div>
  );
}

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  className?: string;
}

export function PageHeader({ title, description, eyebrow, actions, back, className }: PageHeaderProps) {
  return (
    <header className={cn('page-header', className)}>
      {back ? <div className="page-header__back">{back}</div> : null}
      <div className="page-header__text">
        {eyebrow ? <div className="page-header__eyebrow">{eyebrow}</div> : null}
        {/* Focusable programmatically so a client-side route change can move
            focus to the new page heading (UI-SHELL-053 / SM-07). */}
        <h1 className="page-header__title" tabIndex={-1}>{title}</h1>
        {description ? <p className="page-header__description">{description}</p> : null}
      </div>
      {actions ? <div className="page-header__actions">{actions}</div> : null}
    </header>
  );
}

export interface PageBodyProps {
  children: ReactNode;
  className?: string;
  /**
   * When true the body does not scroll itself; it becomes a flex column so the
   * list / table / editor inside can own the scroll area.
   */
  fill?: boolean;
}

export function PageBody({ children, className, fill = false }: PageBodyProps) {
  return <div className={cn('page-body', fill && 'page-body--fill', className)}>{children}</div>;
}

/** Toolbar / filter row used above lists and inside cards. */
export function PageToolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('page-toolbar', className)}>{children}</div>;
}
