// React icon layer: every icon comes from lucide-react and is re-exported
// through this single entry so business code never imports another icon set.
// Re-exporting the full Lucide set keeps one outline family available to every
// page without maintaining a hand-curated allow list here.
export * from 'lucide-react';
export type { LucideIcon } from 'lucide-react';
export { Image as ImageIcon, Server as ServerIcon } from 'lucide-react';
