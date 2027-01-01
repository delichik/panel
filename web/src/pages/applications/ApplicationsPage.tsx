import { useCallback, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';

import { ApplicationDetailView } from './ApplicationDetailView';
import ApplicationEditorView from './ApplicationEditorView';
import { ApplicationListView } from './ApplicationListView';
import './applications.css';

const BASE = '/applications/apps';

interface AppsLocationState {
  returnSearch?: string;
  from?: 'list' | 'detail';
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

/** `/applications/apps` with the given list filters plus the selected application. */
function listWithSelection(returnSearch: string, applicationId: string): string {
  const params = new URLSearchParams(returnSearch.startsWith('?') ? returnSearch.slice(1) : returnSearch);
  params.set('application', applicationId);
  const text = params.toString();
  return text ? `${BASE}?${text}` : BASE;
}

/**
 * `/applications/apps` family router (UI-APP-001..024):
 * - `/applications/apps` list (`search`, `page`, `application` URL state in ApplicationListView)
 * - `/applications/apps/create`
 * - `/applications/apps/:applicationId` detail (`tab`, `instance` URL state in ApplicationDetailView)
 * - `/applications/apps/:applicationId/edit`
 *
 * The application list stays mounted underneath detail and editor card
 * dialogs so closing returns immediately with preserved filters and scroll.
 */
export default function ApplicationsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [listRefreshToken, setListRefreshToken] = useState(0);

  const normalized = location.pathname.replace(/\/+$/, '') || '/';
  const routeState = (location.state ?? null) as AppsLocationState | null;
  const returnSearch =
    routeState && typeof routeState.returnSearch === 'string'
      ? routeState.returnSearch
      : listQueryFromSearch(location.search);

  const bumpListRefresh = useCallback(() => {
    setListRefreshToken((value) => value + 1);
  }, []);

  const openList = useCallback(() => {
    navigate(withQuery(BASE, returnSearch));
  }, [navigate, returnSearch]);

  const openCreate = useCallback(() => {
    navigate(`${BASE}/create`, { state: { returnSearch, from: 'list' } });
  }, [navigate, returnSearch]);

  const openDetail = useCallback(
    (applicationId: string, preserved: URLSearchParams) => {
      const query = preserved.toString();
      const search = query ? `?${query}` : '';
      navigate(`${BASE}/${encodeURIComponent(applicationId)}${search}`, { state: { returnSearch: search } });
    },
    [navigate],
  );

  const openEditFromList = useCallback(
    (applicationId: string, preserved: URLSearchParams) => {
      const query = preserved.toString();
      const search = query ? `?${query}` : '';
      navigate(`${BASE}/${encodeURIComponent(applicationId)}/edit`, {
        state: { returnSearch: search, from: 'list' },
      });
    },
    [navigate],
  );

  const openEdit = useCallback(
    (applicationId: string) => {
      navigate(`${BASE}/${encodeURIComponent(applicationId)}/edit`, {
        state: { returnSearch, from: 'detail' },
      });
    },
    [navigate, returnSearch],
  );

  const detailId = normalized.startsWith(`${BASE}/`)
    ? normalized.slice(BASE.length + 1)
    : '';
  const segments = detailId ? detailId.split('/') : [];

  const isCreate = normalized === `${BASE}/create`;
  const isEdit = segments.length === 2 && segments[1] === 'edit' && Boolean(segments[0]);
  const isDetail = segments.length === 1 && Boolean(segments[0]);
  const isList = normalized === BASE;

  if (!isList && !isCreate && !isEdit && !isDetail) {
    // Unknown path under this family: send the user to the application list.
    return <Navigate replace to={withQuery(BASE, returnSearch)} />;
  }

  let overlay = null;
  if (isCreate) {
    overlay = (
      <ApplicationEditorView
        key="create"
        onCancel={openList}
        onDone={(applicationId) => {
          bumpListRefresh();
          if (applicationId) navigate(listWithSelection(returnSearch, applicationId));
          else openList();
        }}
      />
    );
  } else if (isEdit) {
    const applicationId = safeDecode(segments[0]);
    overlay = (
      <ApplicationEditorView
        key={`edit-${applicationId}`}
        applicationId={applicationId}
        // UI-APP-023: cancel/back always returns to the list with the edited
        // application selected, regardless of how the editor was opened.
        onCancel={() => navigate(listWithSelection(returnSearch, applicationId))}
        onDone={(savedId) => {
          bumpListRefresh();
          // UI-APP-022: a successful save selects the new application in the list.
          navigate(listWithSelection(returnSearch, savedId || applicationId));
        }}
      />
    );
  } else if (isDetail) {
    const applicationId = safeDecode(segments[0]);
    overlay = (
      <ApplicationDetailView
        key={`detail-${applicationId}`}
        applicationId={applicationId}
        onBack={openList}
        onOpenEdit={openEdit}
        onMutated={bumpListRefresh}
      />
    );
  }

  return (
    <>
      <ApplicationListView
        key="list"
        refreshToken={listRefreshToken}
        onCreate={openCreate}
        onOpenDetail={openDetail}
        onOpenEdit={openEditFromList}
      />
      {overlay}
    </>
  );
}
