/**
 * Shared local-asset types for the applications editor.
 *
 * The editor keeps every file change (text, binary, archive) in local pending
 * state (`localAssets.ts`) and only flushes the mutations to the edit session
 * when the page is saved. Facilities may reuse these types for their own asset
 * flows.
 */
export type AssetFileKind = 'text' | 'binary' | 'archive';

/** A file as shown by the asset manager: committed baseline ⊕ local pending. */
export interface AssetFileItem {
  /** Stable identity: the committed file name, or the new name for a new file. */
  key: string;
  name: string;
  filename?: string;
  kind: AssetFileKind;
  size: number;
  sha256?: string;
  editable: boolean;
}

/** Map a committed application file kind/content type onto the editor asset kind. */
export function assetKindFromCommitted(kind: string, contentType = ''): AssetFileKind {
  if (kind === 'archive') return 'archive';
  if (kind === 'template' || (kind !== 'binary' && /^text\/|json|yaml|xml|javascript|shell|nginx/i.test(contentType))) {
    return 'text';
  }
  return 'binary';
}
