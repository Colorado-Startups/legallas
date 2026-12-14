(function () {
  const statusEl = document.getElementById("status-line");
  const checkBtn = document.getElementById("check-state");
  if (!statusEl || !checkBtn) return;

  checkBtn.addEventListener("click", async () => {
    const tauri = window.__TAURI__;
    if (!tauri || !tauri.core || typeof tauri.core.invoke !== "function") {
      statusEl.textContent = "Tauri IPC bridge unavailable outside the desktop shell.";
      return;
    }
    checkBtn.disabled = true;
    statusEl.textContent = "Checking local desktop state...";
    try {
      const saved = await tauri.core.invoke("state_load");
      const hasPrefix = await tauri.core.invoke("secret_has", {
        key: "legallas-control-prefix",
      });
      statusEl.textContent =
        "Connected. Saved state: " +
        (saved ? "present" : "empty") +
        " | Keyring control prefix: " +
        (hasPrefix ? "set" : "unset");
    } catch (err) {
      statusEl.textContent = "IPC check failed: " + String(err);
    } finally {
      checkBtn.disabled = false;
    }
  });
})();
