// lib/googleApi.js — thin wrapper around Drive v3 + Sheets v4 REST APIs.
// Auth is handled by chrome.identity, so there is no backend involved.

const DRIVE_BASE = "https://www.googleapis.com/drive/v3";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

function getAuthToken({ interactive = true } = {}) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(chrome.runtime.lastError || new Error("No token returned"));
        return;
      }
      resolve(token);
    });
  });
}

async function authedFetch(url, options = {}) {
  const token = await getAuthToken();
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Google API error ${res.status}: ${text}`);
  }
  return res.json();
}

/** Search the user's Drive for existing Google Sheets matching a query string. */
async function searchSheets(query, maxResults = 10) {
  const q = encodeURIComponent(
    `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false` +
      (query ? ` and name contains '${query.replace(/'/g, "\\'")}'` : "")
  );
  const url = `${DRIVE_BASE}/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=${maxResults}`;
  const data = await authedFetch(url);
  return data.files || [];
}

/** List the tab (sheet) names inside a given spreadsheet. */
async function listTabs(spreadsheetId) {
  const url = `${SHEETS_BASE}/${spreadsheetId}?fields=sheets.properties.title`;
  const data = await authedFetch(url);
  return (data.sheets || []).map((s) => s.properties.title);
}

/** Create a brand new spreadsheet with one tab, returns { id, name }. */
async function createSheet(title, tabName = "Sheet1") {
  const url = SHEETS_BASE;
  const body = {
    properties: { title },
    sheets: [{ properties: { title: tabName } }]
  };
  const data = await authedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { id: data.spreadsheetId, name: title, tab: tabName };
}

/** Search the user's Drive for folders matching a query string. */
async function searchFolders(query, maxResults = 10) {
  const q = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and trashed=false` +
      (query ? ` and name contains '${query.replace(/'/g, "\\'")}'` : "")
  );
  const url = `${DRIVE_BASE}/files?q=${q}&fields=files(id,name)&orderBy=name&pageSize=${maxResults}`;
  const data = await authedFetch(url);
  return data.files || [];
}

/** Create a new folder, at My Drive root or inside a given parent folder id. */
async function createFolder(name, parentId) {
  const url = DRIVE_BASE + "/files";
  const body = { name, mimeType: "application/vnd.google-apps.folder" };
  if (parentId) body.parents = [parentId];
  const data = await authedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { id: data.id, name };
}

/** Search for folders with an exact name inside a specific parent (root if omitted). */
async function searchFoldersInParent(name, parentId, maxResults = 5) {
  const parentClause = `'${parentId || "root"}' in parents`;
  const q = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and trashed=false and name='${name.replace(/'/g, "\\'")}' and ${parentClause}`
  );
  const url = `${DRIVE_BASE}/files?q=${q}&fields=files(id,name)&pageSize=${maxResults}`;
  const data = await authedFetch(url);
  return data.files || [];
}

/** Resolve a "/"-separated folder path like "Finance/PNL/2026", creating any
 *  segment that doesn't already exist under its parent and reusing the ones
 *  that do (so typing the same path twice never creates duplicates). Returns
 *  the leaf folder as { id, name } where name is the full path for display. */
async function resolveFolderPath(path) {
  const segments = path.split("/").map((s) => s.trim()).filter(Boolean);
  let parentId = null;
  for (const segment of segments) {
    const matches = await searchFoldersInParent(segment, parentId, 5);
    const exact = matches.find((f) => f.name.trim().toLowerCase() === segment.toLowerCase());
    parentId = exact ? exact.id : (await createFolder(segment, parentId)).id;
  }
  return { id: parentId, name: segments.join(" / ") };
}

/** The user's most recently modified Drive folders, for quick-pick suggestions. */
async function recentFolders(maxResults = 5) {
  const q = encodeURIComponent(`mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const url = `${DRIVE_BASE}/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=${maxResults}`;
  const data = await authedFetch(url);
  return data.files || [];
}

/** Move a Drive file out of My Drive root and into a specific folder. */
async function moveFileToFolder(fileId, folderId) {
  const url = `${DRIVE_BASE}/files/${fileId}?addParents=${folderId}&removeParents=root&fields=id,parents`;
  return authedFetch(url, { method: "PATCH" });
}

/** Add a new tab to an existing spreadsheet. */
async function addTab(spreadsheetId, tabName) {
  const url = `${SHEETS_BASE}/${spreadsheetId}:batchUpdate`;
  await authedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabName } } }]
    })
  });
}

/** Append 2D array of rows (first row can be headers) to a given tab. */
async function appendRows(spreadsheetId, tabName, rows) {
  const range = encodeURIComponent(`${tabName}!A1`);
  const url = `${SHEETS_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  return authedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ values: rows })
  });
}

/** Read a range of cell values back out of a tab — used to sample an
 *  already-open, already-saved sheet for AI classification when tagging it
 *  into a category (as opposed to reading rows from a downloaded file). */
async function getSheetValues(spreadsheetId, tabName, range = "A1:Z50") {
  const encodedRange = encodeURIComponent(`${tabName}!${range}`);
  const url = `${SHEETS_BASE}/${spreadsheetId}/values/${encodedRange}`;
  const data = await authedFetch(url);
  return data.values || [];
}

/** Convenience: build a direct link a human can click. */
function sheetLink(spreadsheetId) {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}

/** Check for an existing token without popping the sign-in prompt. */
function getAuthTokenSilent() {
  return new Promise((resolve) => {
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      resolve(chrome.runtime.lastError ? null : token);
    });
  });
}

/** Whether Drive/Sheets access is currently granted — no extra scope needed. */
async function isConnected() {
  const token = await getAuthTokenSilent();
  return !!token;
}

/** Drop the cached OAuth token so the next call re-prompts sign-in. */
function disconnect() {
  return new Promise((resolve) => {
    chrome.identity.getAuthToken({ interactive: false }, (token) => {
      if (token) {
        chrome.identity.removeCachedAuthToken({ token }, resolve);
      } else {
        resolve();
      }
    });
  });
}

// Exposed as a global object since this file is loaded via a plain <script> tag
window.GoogleApi = {
  getAuthToken,
  searchSheets,
  searchFolders,
  searchFoldersInParent,
  resolveFolderPath,
  recentFolders,
  createFolder,
  moveFileToFolder,
  listTabs,
  createSheet,
  addTab,
  appendRows,
  getSheetValues,
  sheetLink,
  getAuthTokenSilent,
  isConnected,
  disconnect
};
