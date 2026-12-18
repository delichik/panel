import { useCallback } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';

import { ApplicationDetailView } from './ApplicationDetailView';
import ApplicationEditorView from './ApplicationEditorView';
import { ApplicationListView } from './ApplicationListView';
import './applications.css';

const BASE = '/applications/apps';

interface AppsLocationState {
  returnSearch?: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Keep only the list-view query keys (`search`, `page`) when returning from a detail/edit URL. */
function listQueryFromSearch(search: string): string {
  const current = new URLSearchParams(search);
  const next = new URLSearchParams();
  const searchValue = current.get('search');
  const page = current.get('page');
  if (searchValue) next.set('search', searchValue);
  if (page) next.set('page', page);
  const text = next.toString();
  return text ? `?${text}` : '';
}

function withQuery(path: string, returnSearch: string): string {
  return returnSearch ? `${path}${returnSearch}` : path;
}

/**
 * `/applications/apps` family router (UI-APP-001..024):
 * - `/applications/apps` list (`search`, `page`, `application` URL state in ApplicationListView)
 * - `/applications/apps/create`
 * - `/applications/apps/:applicationId` detail (`tab`, `instance` URL state in ApplicationDetailView)
 * - `/applications/apps/:applicationId/edit`
 *
 * List search/page survive the detail → edit → detail round-trip through
 * location state and the detail URL, so returning to the list restores the
 * previous query state. The facility-apps and registries families are separate
 * pages owned by the facilities module.
 */
export default function ApplicationsPage() {
  const location = useLocation();
  const navigate = useNavigate();

  const normalized = location.pathname.replace(/\/+$/, '') || '/';
  const routeState = (location.state ?? null) as AppsLocationState | null;
  const returnSearch =
    routeState && typeof routeState.returnSearch === 'string'
      ? routeState.returnSearch
      : listQueryFromSearch(location.search);

  const openList = useCallback(() => {
    navigate(withQuery(BASE, returnSearch));
  }, [navigate, returnSearch]);

  const openCreate = useCallback(() => {
    navigate(`${BASE}/create`, { state: { returnSearch } });
  }, [navigate, returnSearch]);

  const openDetail = useCallback(
    (applicationId: string, preserved: URLSearchParams) => {
      const query = preserved.toString();
      const search = query ? `?${query}` : '';
      navigate(`${BASE}/${encodeURIComponent(applicationId)}${search}`, { state: { returnSearch: search } });
    },
    [navigate],
  );

  const openEdit = useCallback(
    (applicationId: string) => {
      navigate(`${BASE}/${encodeURIComponent(applicationId)}/edit`, { state: { returnSearch } });
    },
    [navigate, returnSearch],
  );

  const detailId = normalized.startsWith(`${BASE}/`)
    ? normalized.slice(BASE.length + 1)
    : '';
  const segments = detailId ? detailId.split('/') : [];

  if (normalized === `${BASE}/create`) {
    return (
      <ApplicationEditorView
        key="create"
        onCancel={openList}
        onDone={(applicationId) => {
          if (applicationId) navigate(withQuery(`${BASE}/${encodeURIComponent(applicationId)}`, returnSearch));
          else openList();
        }}
      />
    );
  }

  if (segments.length === 2 && segments[1] === 'edit' && segments[0]) {
    const applicationId = safeDecode(segments[0]);
    return (
      <ApplicationEditorView
        key={`edit-${applicationId}`}
        applicationId={applicationId}
        onCancel={() => navigate(withQuery(`${BASE}/${encodeURIComponent(applicationId)}`, returnSearch))}
        onDone={(savedId) => {
          const target = savedId || applicationId;
          navigate(withQuery(`${BASE}/${encodeURIComponent(target)}`, returnSearch));
        }}
      />
    );
  }

  if (segments.length === 1 && segments[0]) {
    const applicationId = safeDecode(segments[0]);
    return (
      <ApplicationDetailView
        key={`detail-${applicationId}`}
        applicationId={applicationId}
        onBack={openList}
        onOpenEdit={openEdit}
      />
    );
  }

  if (normalized === BASE) {
    return (
      <ApplicationListView
        key="list"
        onCreate={openCreate}
        onOpenDetail={openDetail}
      />
    );
  }

  // Unknown path under this family: send the user to the application list.
  return <Navigate replace to={withQuery(BASE, returnSearch)} />;
}
