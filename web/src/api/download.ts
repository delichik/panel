import { fetchBlob, filenameFromDisposition, type DownloadResult } from './client';

export type { DownloadResult } from './client';
export { filenameFromDisposition } from './client';

export interface DownloadOptions extends RequestInit {
  /** Override the default download timeout (ms). 0 disables the timeout. */
  timeoutMs?: number;
  /** Set to false to suppress the global on-401 handler for this download. */
  triggerUnauthorized?: boolean;
}

export async function fetchDownload(path: string, options: DownloadOptions = {}, fallbackFilename = 'download.bin'): Promise<DownloadResult> {
  return fetchBlob(path, {
    method: options.method,
    headers: options.headers,
    signal: options.signal ?? undefined,
    timeoutMs: options.timeoutMs,
    triggerUnauthorized: options.triggerUnauthorized,
    fallbackFilename,
  });
}

export function saveBlobDownload({ blob, filename }: DownloadResult) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}