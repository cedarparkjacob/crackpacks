(() => {
  "use strict";
  const VERSION_FILE = "/version.json";
  const DISPLAY_ID = "crackpacks-version";
  if (document.getElementById(DISPLAY_ID)) return;

  const style = document.createElement("style");
  style.textContent = `
    #crackpacks-version {
      position: fixed; right: 12px; bottom: 10px; z-index: 99999;
      font: 11px/1.4 system-ui, sans-serif; color: #8b93a7;
      opacity: 0.7; cursor: default; user-select: none;
    }
    #crackpacks-version:hover { opacity: 1; }
  `;
  (document.head || document.documentElement).appendChild(style);

  const display = document.createElement("div");
  display.id = DISPLAY_ID;
  display.textContent = "v01";
  display.title = "Crackpacks version";
  (document.body || document.documentElement).appendChild(display);

  fetch(VERSION_FILE, { cache: "no-store" })
    .then(response => {
      if (!response.ok) throw new Error("Version file returned HTTP " + response.status);
      return response.json();
    })
    .then(data => {
      display.textContent = data.version || "Version unavailable";
      display.title = [
        data.commit ? "Commit: " + data.commit : "",
        data.updated ? "Updated: " + new Date(data.updated).toLocaleString() : ""
      ].filter(Boolean).join("\n") || "Crackpacks version";
    })
    .catch(error => {
      console.error("[Crackpacks Version]", error);
      display.textContent = "v01";
    });
})();
