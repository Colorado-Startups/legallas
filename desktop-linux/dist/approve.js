(function () {
  const payloadEl = document.getElementById("approval-payload");
  const statusEl = document.getElementById("approval-status");
  const approveBtn = document.getElementById("approve-btn");
  const denyBtn = document.getElementById("deny-btn");
  if (!payloadEl || !statusEl || !approveBtn || !denyBtn) return;

  let currentDigest = "";

  async function init() {
    const tauri = window.__TAURI__;
    if (!tauri || !tauri.core || typeof tauri.core.invoke !== "function") {
      payloadEl.textContent = "Tauri IPC bridge unavailable.";
      return;
    }
    try {
      const view = await tauri.core.invoke("approve_ready");
      payloadEl.textContent = view.payload || "";
      currentDigest = view.digest || "";
      approveBtn.disabled = !currentDigest;
      denyBtn.disabled = false;
    } catch (err) {
      payloadEl.textContent = "Failed to load approval request: " + String(err);
    }
  }

  async function respond(approved) {
    const tauri = window.__TAURI__;
    approveBtn.disabled = true;
    denyBtn.disabled = true;
    try {
      await tauri.core.invoke("approve_answer", {
        approved: approved,
        digest: currentDigest,
      });
    } catch (err) {
      statusEl.textContent = "Response failed: " + String(err);
      approveBtn.disabled = false;
      denyBtn.disabled = false;
    }
  }

  approveBtn.addEventListener("click", () => respond(true));
  denyBtn.addEventListener("click", () => respond(false));
  init();
})();
