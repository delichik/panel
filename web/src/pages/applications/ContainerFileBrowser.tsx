import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Download, File, FileText, Folder, FolderOpen, RefreshCcw } from '@/icons';
import { applicationsApi } from '@/api/applications';
import { saveBlobDownload } from '@/api/download';
import type { ApplicationRuntimeInstance, ContainerDirResult, ContainerFileEntry, ContainerFilePreviewResult } from '@/types/applications';
import { Button, CodeEditor, Dialog, EmptyState, FormField, InfoBar, Select, Skeleton, Table, type TableProps } from '@/components/ui';
import { inferCodeEditorLanguage } from '@/components/ui/codeEditorLanguage';
import { formatDateTime } from '@/utils/datetime';
import { useI18n } from '@/i18n';

export interface ContainerFileBrowserProps {
  applicationId: string;
  instances: ApplicationRuntimeInstance[];
  loading?: boolean;
}

function instanceIdOf(instance: ApplicationRuntimeInstance): string {
  return instance.instanceId || instance.id || '';
}

function instanceReadable(instance: ApplicationRuntimeInstance): boolean {
  const status = (instance.status || instance.state || '').toLowerCase();
  return Boolean(instanceIdOf(instance)) && !['missing', 'purged', 'deleted', 'removed'].includes(status);
}

function formatBytes(size: number | undefined): string {
  const value = Number(size ?? 0);
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function parentContainerPath(path: string): string {
  const trimmed = (path || '/').replace(/\/+$/, '') || '/';
  const index = trimmed.lastIndexOf('/');
  if (index <= 0) return '/';
  return trimmed.slice(0, index);
}

export function joinContainerPath(base: string, name: string): string {
  const current = (base || '/').replace(/\/+$/, '') || '/';
  const child = (name || '').replace(/^\/+/, '');
  return current === '/' ? `/${child}` : `${current}/${child}`;
}

/**
 * Read-only container file browser: browse directories of a selected runtime
 * instance, preview text files in a Dialog with the shared CodeEditor, and
 * download individual files through the authorized content API.
 */
export function ContainerFileBrowser({ applicationId, instances, loading = false }: ContainerFileBrowserProps) {
  const { t } = useI18n();
  const readable = useMemo(() => instances.filter(instanceReadable), [instances]);
  const options = useMemo(
    () => readable.map((instance) => ({
      value: instanceIdOf(instance),
      label: `${instance.serverName || instance.serverId || '—'} · ${instance.containerName || instance.containerId || instanceIdOf(instance)}`,
    })),
    [readable],
  );
  const [selected, setSelected] = useState('');
  const [path, setPath] = useState('/');
  const [dir, setDir] = useState<ContainerDirResult | null>(null);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState('');
  const dirSeq = useRef(0);
  const [downloading, setDownloading] = useState('');
  const [downloadError, setDownloadError] = useState('');

  useEffect(() => {
    if (!options.length) {
      setSelected('');
      return;
    }
    setSelected((current) => (current && options.some((option) => option.value === current) ? current : options.length === 1 ? options[0].value : ''));
  }, [options]);

  useEffect(() => {
    setPath('/');
  }, [selected]);

  const loadDir = useCallback(async (instanceId: string, targetPath: string) => {
    if (!instanceId) return;
    const seq = ++dirSeq.current;
    setDirLoading(true);
    setDirError('');
    try {
      const result = await applicationsApi.listContainerFiles(applicationId, { instanceId, path: targetPath });
      if (seq !== dirSeq.current) return;
      setDir(result);
      setPath(result.path || targetPath || '/');
    } catch (err) {
      if (seq !== dirSeq.current) return;
      setDir(null);
      setDirError(err instanceof Error ? err.message : t('applicationsPage.containerFilesLoadFailed'));
    } finally {
      if (seq === dirSeq.current) setDirLoading(false);
    }
  }, [applicationId, t]);

  useEffect(() => {
    if (!selected) return;
    void loadDir(selected, path);
  }, [selected, path, loadDir]);

  // Preview state.
  const [previewEntry, setPreviewEntry] = useState<ContainerFileEntry | null>(null);
  const [preview, setPreview] = useState<ContainerFilePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const previewSeq = useRef(0);

  const openPreview = useCallback(async (entry: ContainerFileEntry) => {
    if (!selected) return;
    setPreviewEntry(entry);
    setPreview(null);
    setPreviewError('');
    setPreviewLoading(true);
    const seq = ++previewSeq.current;
    try {
      const result = await applicationsApi.previewContainerFile(applicationId, { instanceId: selected, path: entry.path });
      if (seq !== previewSeq.current) return;
      setPreview(result);
    } catch (err) {
      if (seq !== previewSeq.current) return;
      setPreviewError(err instanceof Error ? err.message : t('applicationsPage.containerFilesPreviewFailed'));
    } finally {
      if (seq === previewSeq.current) setPreviewLoading(false);
    }
  }, [applicationId, selected, t]);

  const closePreview = useCallback(() => {
    previewSeq.current += 1;
    setPreviewEntry(null);
    setPreview(null);
    setPreviewError('');
    setPreviewLoading(false);
  }, []);

  async function download(entry: ContainerFileEntry) {
    if (!selected) return;
    setDownloading(entry.path);
    setDownloadError('');
    try {
      const result = await applicationsApi.downloadContainerFile(applicationId, { instanceId: selected, path: entry.path }, entry.name || 'download.bin');
      saveBlobDownload(result);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : t('applicationsPage.containerFilesDownloadFailed'));
    } finally {
      setDownloading('');
    }
  }

  const entries = dir?.entries ?? [];
  const columns: TableProps['children'] = null as never;
  void columns;

  function enter(entry: ContainerFileEntry) {
    if (entry.type === 'dir') {
      setPath(entry.path || joinContainerPath(path, entry.name));
      return;
    }
    if (entry.type === 'symlink') {
      // Symlinks to directories are common inside containers; try to enter and
      // let the directory read fall back to a preview when it is a file.
      setPath(entry.path || joinContainerPath(path, entry.name));
      return;
    }
    void openPreview(entry);
  }

  if (loading && !instances.length) {
    return (
      <div className="apps-container-files">
        <Skeleton height={36} />
        <Skeleton height={200} />
      </div>
    );
  }

  if (!instances.length) {
    return (
      <EmptyState
        title={t('applicationsPage.containerFilesNoInstances')}
        description={t('applicationsPage.containerFilesNoInstancesHint')}
      />
    );
  }

  if (!readable.length) {
    return (
      <EmptyState
        title={t('applicationsPage.containerFilesNoInstances')}
        description={t('applicationsPage.containerFilesNoInstancesHint')}
      />
    );
  }

  const currentDirError = dirError && !dir ? dirError : '';

  return (
    <div className="apps-container-files">
      <div className="apps-toolbar">
        <FormField label={t('appsUi.containerFiles.instance')}>
          <Select
            value={selected}
            options={options}
            placeholder={t('appsUi.containerFiles.selectInstance')}
            onChange={(event) => setSelected(event.target.value)}
          />
        </FormField>
        <div className="apps-toolbar__actions">
          <Button
            size="sm"
            variant="secondary"
            icon={<ArrowUp size={14} />}
            disabled={!selected || path === '/' || dirLoading}
            onClick={() => setPath(parentContainerPath(path))}
          >
            {t('applicationsPage.containerFilesUp')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCcw size={14} />}
            loading={dirLoading}
            disabled={!selected}
            onClick={() => void loadDir(selected, path)}
          >
            {t('v3.common.refresh')}
          </Button>
        </div>
      </div>

      <div className="apps-pathbar" aria-label={t('applicationsPage.containerFilesPath')}>
        <FolderOpen size={15} aria-hidden="true" />
        <span className="apps-pathbar__label">{t('applicationsPage.containerFilesPath')}</span>
        <code className="apps-pathbar__path" title={path}>{path}</code>
        {dir?.containerName ? <span className="apps-pathbar__meta">{dir.containerName}</span> : null}
        <span className="apps-readonly-tag">{t('applicationsPage.containerFilesReadOnly')}</span>
      </div>

      {dirError && !dirLoading ? (
        <InfoBar tone="danger" title={t('applicationsPage.containerFilesLoadFailed')}>
          <div className="apps-inline-error">
            <span>{dirError}</span>
            <Button size="sm" variant="secondary" onClick={() => void loadDir(selected, path)}>{t('v3.common.retry')}</Button>
          </div>
        </InfoBar>
      ) : null}

      {dir?.truncated ? (
        <InfoBar tone="warning" title={t('applicationsPage.containerFilesTruncatedTitle')}>
          {t('applicationsPage.containerFilesTruncatedHint')}
        </InfoBar>
      ) : null}

      {downloadError ? (
        <InfoBar tone="danger" title={t('applicationsPage.containerFilesDownloadFailed')} onClose={() => setDownloadError('')} closable>
          {downloadError}
        </InfoBar>
      ) : null}

      {currentDirError ? (
        <EmptyState
          title={t('applicationsPage.containerFilesLoadFailed')}
          description={currentDirError}
          action={<Button size="sm" variant="secondary" icon={<RefreshCcw size={14} />} onClick={() => void loadDir(selected, path)}>{t('v3.common.retry')}</Button>}
        />
      ) : dirLoading && !dir ? (
        <div className="apps-container-files__skeleton" aria-busy="true">
          <Skeleton height={32} lines={1} />
          <Skeleton height={32} />
          <Skeleton height={32} />
          <Skeleton height={32} />
        </div>
      ) : (
        <Table density="sm" stickyHeader>
          <thead>
            <tr>
              <th scope="col">{t('v3.common.name')}</th>
              <th scope="col">{t('appsUi.containerFiles.type')}</th>
              <th scope="col">{t('applicationsPage.containerFilesSize')}</th>
              <th scope="col">{t('applicationsPage.containerFilesMode')}</th>
              <th scope="col">{t('applicationsPage.containerFilesModified')}</th>
              <th scope="col" className="apps-cell-right">{t('v3.common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.length ? entries.map((entry) => (
              <tr key={entry.path || entry.name}>
                <td>
                  <button type="button" className="apps-file-link" onClick={() => enter(entry)} title={entry.linkTarget || entry.name}>
                    {entry.type === 'dir' ? <Folder size={15} aria-hidden="true" /> : entry.type === 'file' ? <File size={15} aria-hidden="true" /> : <FileText size={15} aria-hidden="true" />}
                    <span>{entry.name}</span>
                  </button>
                </td>
                <td>{entry.type === 'dir' ? t('appsUi.containerFiles.typeDir') : entry.type === 'file' ? t('appsUi.containerFiles.typeFile') : entry.type === 'symlink' ? t('appsUi.containerFiles.typeSymlink') : entry.type || '—'}</td>
                <td className="apps-mono-cell">{entry.type === 'dir' ? '—' : formatBytes(entry.size)}</td>
                <td className="apps-mono-cell">{entry.mode || '—'}</td>
                <td className="apps-mono-cell">{entry.modTime ? formatDateTime(entry.modTime, '—') : '—'}</td>
                <td className="apps-cell-right">
                  {entry.type !== 'dir' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Download size={14} />}
                      loading={downloading === entry.path}
                      disabled={!selected || (downloading !== '' && downloading !== entry.path)}
                      onClick={() => void download(entry)}
                      aria-label={`${t('appsUi.containerFiles.download')} ${entry.name}`}
                    >
                      {t('appsUi.containerFiles.download')}
                    </Button>
                  ) : null}
                </td>
              </tr>
            )) : (
              <tr>
                <td colSpan={6}>
                  <EmptyState
                    compact
                    icon={<FolderOpen size={20} />}
                    title={selected ? t('applicationsPage.containerFilesEmptyDir') : t('appsUi.containerFiles.selectInstance')}
                    description={selected ? t('applicationsPage.containerFilesEmptyDirHint') : t('appsUi.containerFiles.selectInstanceHint')}
                  />
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      )}

      <Dialog
        open={Boolean(previewEntry)}
        onOpenChange={(next) => { if (!next) closePreview(); }}
        title={previewEntry ? `${t('applicationsPage.containerFilesPreview')} · ${previewEntry.name}` : t('applicationsPage.containerFilesPreview')}
        description={previewEntry?.path}
        size="xl"
        footer={(
          <>
            {previewEntry && !preview?.isBinary && !previewError ? (
              <Button
                variant="secondary"
                icon={<Download size={14} />}
                loading={downloading === previewEntry.path}
                onClick={() => void download(previewEntry)}
              >
                {t('appsUi.containerFiles.download')}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={closePreview}>{t('v3.common.close')}</Button>
          </>
        )}
      >
        <div className="apps-file-preview">
          {previewLoading ? (
            <div className="apps-file-preview__loading" aria-busy="true"><Skeleton height={280} /></div>
          ) : previewError ? (
            <InfoBar tone="danger" title={t('applicationsPage.containerFilesPreviewFailed')}>
              <div className="apps-inline-error">
                <span>{previewError}</span>
                {previewEntry ? <Button size="sm" variant="secondary" onClick={() => void openPreview(previewEntry)}>{t('v3.common.retry')}</Button> : null}
              </div>
            </InfoBar>
          ) : preview ? (
            <>
              <div className="apps-file-preview__meta">
                <span>{formatBytes(preview.size)}</span>
                <span>{preview.contentType || '—'}</span>
                <span>{preview.mode || '—'}</span>
                <span>{preview.modTime ? formatDateTime(preview.modTime, '—') : '—'}</span>
              </div>
              {preview.isBinary ? (
                <InfoBar tone="info" title={t('applicationsPage.containerFilesBinaryTitle')}>
                  {t('applicationsPage.containerFilesBinaryHint')}
                </InfoBar>
              ) : (
                <>
                  {preview.truncated ? (
                    <InfoBar tone="warning" title={t('applicationsPage.containerFilesPreviewTruncatedTitle')}>
                      {t('applicationsPage.containerFilesPreviewTruncatedHint')}
                    </InfoBar>
                  ) : null}
                  <CodeEditor
                    value={preview.content || ''}
                    language={inferCodeEditorLanguage(preview.name || previewEntry?.name || '')}
                    readOnly
                    height={360}
                    ariaLabel={t('applicationsPage.containerFilesPreview')}
                  />
                </>
              )}
            </>
          ) : null}
        </div>
      </Dialog>
    </div>
  );
}

export default ContainerFileBrowser;
