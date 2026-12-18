import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { setAuthTokenProvider } from './api/client';
import App from './app/App';
import { useSessionStore } from './stores/session';
import './styles/tokens.css';
import './styles/base.css';
import './components/ui/ui.css';
import './components/layout/page.css';

void bootstrap();

async function bootstrap() {
  try {
    if (import.meta.env.VITE_PANEL_TEST_MODE === 'true') {
      const { installMockApi } = await import('./mocks/browser');
      // 浏览器 Mock 模式模拟真实后端：整页导航（还原后跳转 /maintenance/restore）后，
      // 备份/恢复相关状态仍通过 sessionStorage 快照存活；单元测试默认不持久化。
      installMockApi({ persist: true });
    }

    setAuthTokenProvider(() => useSessionStore.getState().token);
    const session = useSessionStore.getState();
    await session.restore();
    await session.ensureSetupStatus();

    const rootElement = document.getElementById('app');
    if (!rootElement) throw new Error('Missing application root element.');
    createRoot(rootElement).render(
      <StrictMode>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </StrictMode>,
    );
  } catch (error) {
    console.error('Failed to bootstrap Seamark:', error);
    const root = document.getElementById('app');
    if (root) {
      root.innerHTML = [
        '<div style="min-height:100dvh;display:grid;place-items:center;padding:2rem;background:var(--color-bg,#f5f7fa);color:var(--color-text,#132438);font-family:Inter,system-ui,sans-serif;text-align:center">',
        '  <div>',
        '    <h1 style="font-size:1.4375rem;margin:0 0 0.5rem">Seamark failed to start</h1>',
        '    <p style="margin:0;font-size:0.8125rem;opacity:0.75">The application could not be loaded. Refresh the page to try again.</p>',
        '  </div>',
        '</div>',
      ].join('');
    }
  }
}
