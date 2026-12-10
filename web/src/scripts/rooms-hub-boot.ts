// SPDX-License-Identifier: Apache-2.0
// Tiny eager boot for /rooms/: the interactive hub stays in a lazy chunk until the shell has painted.
const start = () => void import('./rooms-hub.ts').then(({ startRoomsHub }) => startRoomsHub());
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
export {};
