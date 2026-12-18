import clsx, { type ClassValue } from 'clsx';

/** Join conditional class names. Shared by the UI kit and page layouts. */
export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}
