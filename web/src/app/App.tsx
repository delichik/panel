import { useEffect } from 'react';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import ToastProvider from '@/components/ui/Toast';
import { bootstrapAppearance } from '@/design/appearance';
import { AppRoutes } from './router';

/**
 * Application root: one toast stack, one blocking error-dialog host above the
 * router so shell-level and page-level action failures share a single layer.
 * The cached appearance is applied before first paint (index.html) and then
 * refreshed from the server as soon as the app boots.
 */
export default function App() {
  useEffect(() => {
    void bootstrapAppearance();
  }, []);

  return (
    <ToastProvider>
      <ErrorDialogHost>
        <AppRoutes />
      </ErrorDialogHost>
    </ToastProvider>
  );
}
