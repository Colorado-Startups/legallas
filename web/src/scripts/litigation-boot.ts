// SPDX-License-Identifier: Apache-2.0
// The status wizard loads after the shell; the boot stays small on every visit.
const boot = () => void import('./litigation-wizard.ts');
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
else boot();
