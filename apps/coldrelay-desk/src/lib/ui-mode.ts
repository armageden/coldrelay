// Small pure UI-mode helpers for the desk workbench.

/**
 * In Zero-Key mode the assistant panel starts collapsed so the workbench stays
 * the focus; it opens on demand for a run (consent cards) or model settings.
 * When a BYOK key is already connected, the assistant panel stays open.
 */
export function assistantCollapsedFor(keyMode: string | undefined): boolean {
  return keyMode === 'missing';
}
