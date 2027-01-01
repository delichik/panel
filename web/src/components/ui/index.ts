/**
 * Seamark shared UI kit — public barrel.
 *
 * Every page imports primitives from `@/components/ui`; the import of
 * `./ui.css` at the bottom of this file is what registers the kit styles in
 * the app bundle (Vite side-effect import). Keep this list in sync with the
 * "Shared UI kit — exact public API" contract in
 * `tmp/web-rewrite/BRIEF.md`.
 */
import './ui.css';

export { cn } from '@/utils/cn';

// Status tone helper (ported from the old app; used by StatusBadge and pages).
export * from './statusTone';

// Primitives.
export * from './Button';
export * from './CopyButton';
export * from './DownloadButton';
export * from './Badge';
export * from './FormField';
export * from './Input';
export * from './Toggle';
export * from './SearchInput';
export * from './SegmentedControl';
export * from './Tabs';
export * from './InfoBar';
export * from './EmptyState';
export * from './Skeleton';
export * from './Progress';
export * from './PropertyList';
export * from './Table';
export * from './Pagination';

// Overlays and feedback.
export * from './Dialog';
export * from './ConfirmDialog';
export * from './Drawer';
export * from './Popover';
export * from './Menu';
export * from './Toast';
export * from './errorDialog';

// Rich editors / visualisation.
export * from './Chart';
export * from './CodeEditor';
export * from './codeEditorLanguage';
