// background.js — MV3 service worker
// Watches for completed downloads, filters to csv/xlsx, and opens the
// routing popup with the download's metadata so the user can send it
// to the right Google Sheet.

const WATCHED_EXTENSIONS = ["csv", "xlsx", "xls"];

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("tutorial.html") });
  }
});

function getExtension(filename) {
  const parts = filename.split(".");
  return parts.length > 1 ? parts.pop().toLowerCase() : "";
}

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || delta.state.current !== "complete") return;

  chrome.downloads.search({ id: delta.id }, async (items) => {
    const item = items && items[0];
    if (!item) return;

    const ext = getExtension(item.filename || "");
    if (!WATCHED_EXTENSIONS.includes(ext)) return;

    const pending = {
      downloadId: item.id,
      filename: item.filename.split(/[\\/]/).pop(),
      fullPath: item.filename,
      sourceUrl: item.finalUrl || item.url || "",
      mime: item.mime || "",
      extension: ext,
      detectedAt: Date.now()
    };

    // Neither pending* key is ever cleared once the popup is done with it —
    // it just gets overwritten by whichever trigger fires next. Clear the
    // OTHER trigger's key here so a stale pendingTagSheet from a previous
    // tag session can never hijack this fresh download popup.
    await chrome.storage.local.set({ pendingFile: pending });
    await chrome.storage.local.remove("pendingTagSheet");
    openPopupWindow();
    notifyUser(pending.filename);
  });
});

// Sent by content/sheetWatcher.js when the user opts into tagging an
// already-open, already-saved Google Sheet into a category — same routing
// popup, just started from a live sheet instead of a finished download.
chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === "tagSheet") {
    chrome.storage.local
      .set({ pendingTagSheet: { spreadsheetId: message.spreadsheetId, title: message.title } })
      .then(() => chrome.storage.local.remove("pendingFile"))
      .then(() => openPopupWindow());
  }
});

function openPopupWindow() {
  const width = 680;
  const height = 640;

  // Centering relative to another browser window (via chrome.windows.getLastFocused)
  // silently falls back to Chrome's own default placement (often a corner) if no
  // matching window exists. chrome.system.display centers on the actual physical
  // screen instead, so it works even with no other windows open.
  chrome.system.display.getInfo((displays) => {
    const primary = (displays && displays.find((d) => d.isPrimary)) || (displays && displays[0]);
    const bounds = {};
    if (primary && primary.workArea) {
      bounds.left = Math.round(primary.workArea.left + (primary.workArea.width - width) / 2);
      bounds.top = Math.round(primary.workArea.top + (primary.workArea.height - height) / 2);
    }
    chrome.windows.create({
      url: chrome.runtime.getURL("popup.html"),
      type: "popup",
      width,
      height,
      focused: true,
      ...bounds
    });
  });
}

function notifyUser(filename) {
  chrome.notifications.create(
    {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "GSheet Router",
      message: `Detected "${filename}" — choose where it goes.`,
      priority: 1
    },
    (notificationId) => {
      setTimeout(() => chrome.notifications.clear(notificationId), 10000);
    }
  );
}
