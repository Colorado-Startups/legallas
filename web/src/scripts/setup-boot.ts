// SPDX-License-Identifier: Apache-2.0
// Minimal eager entry (< 4 KB) for /setup/: lazy-loads setup.ts and handles chunk load failures cleanly.

export const SETUP_FAILED = 'Formation packet did not load. Reload the page to try again.';

export async function bootSetup(
  doc: Pick<Document, 'querySelector'> = document,
  load: () => Promise<unknown> = () => import('./setup.ts'),
): Promise<void> {
  try {
    await load();
  } catch {
    const status = doc.querySelector<HTMLElement>('[data-setup-status]');
    if (status) status.textContent = SETUP_FAILED;
  }
}

if (typeof document !== 'undefined') {
  void bootSetup();
}
