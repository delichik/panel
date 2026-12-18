import { LoaderCircle, RotateCcw } from '@/icons';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui';
import { useLocation } from 'react-router-dom';
import { routeMetaForPath } from './routeMeta';
import './route-fallback.css';

export interface RoutePageFallbackProps {
  onRetry?: () => void;
}

/**
 * Shown while a route chunk or guard bootstrap is pending. The shell header
 * and navigation stay usable; the main region announces its loading state.
 */
export function RoutePageFallback({ onRetry }: RoutePageFallbackProps) {
  const { t } = useI18n();
  const location = useLocation();
  const meta = routeMetaForPath(location.pathname);
  return (
    <div className="route-fallback" role="status" aria-live="polite" aria-busy="true">
      <span className="route-fallback__spinner" aria-hidden="true">
        <LoaderCircle size={22} />
      </span>
      <div className="route-fallback__text">
        <p className="route-fallback__title">{t(meta.titleKey)}</p>
        <p className="route-fallback__hint">{t('common.loading')}</p>
      </div>
      {onRetry ? (
        <Button variant="secondary" size="sm" icon={<RotateCcw size={14} />} onClick={onRetry}>
          {t('common.retry')}
        </Button>
      ) : null}
    </div>
  );
}

export default RoutePageFallback;
