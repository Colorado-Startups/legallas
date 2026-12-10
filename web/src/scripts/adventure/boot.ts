// SPDX-License-Identifier: Apache-2.0
// Minimal eager entry (< 4 KB) for /adventure/: lazy-loads atelier-ui.ts so eager JS budgets stay well under 60 KB.

export const ATELIER_FAILED = 'Chambers Atelier did not load. Reload the page to try again.';

export interface AtelierModule {
  mountAtelier(doc?: Document): Promise<void> | void;
}

export async function startAdventure(
  doc: Pick<Document, 'querySelector'> = document,
  loadAtelier: () => Promise<AtelierModule> = () => import('./atelier-ui.ts'),
): Promise<boolean> {
  const root = doc.querySelector<HTMLElement>('[data-atelier-root]');
  if (!root) return false;
  try {
    const mod = await loadAtelier();
    await mod.mountAtelier(doc as Document);
    return true;
  } catch {
    const status = doc.querySelector<HTMLElement>('[data-atelier-status]');
    if (status) status.textContent = ATELIER_FAILED;
    return false;
  }
}

if (typeof document !== 'undefined') {
  const boot = () => void startAdventure();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}
