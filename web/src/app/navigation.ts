import type { NavigateFunction, NavigateOptions, To } from 'react-router-dom';

let navigatorRef: NavigateFunction | null = null;

export function setNavigator(navigate: NavigateFunction | null) {
  navigatorRef = navigate;
}

/** Imperative navigation for non-React callers (notifications, bridges). */
export function navigateTo(to: To, options?: NavigateOptions) {
  if (navigatorRef) {
    void navigatorRef(to, options);
    return;
  }
  if (typeof window !== 'undefined') {
    const target = typeof to === 'string' ? to : `${to.pathname ?? ''}${to.search ?? ''}${to.hash ?? ''}`;
    window.location.assign(target);
  }
}
