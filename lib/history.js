// lib/history.js — simple append-only log in chrome.storage.local.
// This is what the "dashboard" (options.html) reads from.

const HISTORY_KEY = "history";
const MAX_HISTORY = 200;

async function getHistory() {
  const data = await chrome.storage.local.get(HISTORY_KEY);
  return data[HISTORY_KEY] || [];
}

async function addHistoryEntry(entry) {
  const history = await getHistory();
  history.unshift({ ...entry, id: crypto.randomUUID(), timestamp: Date.now() });
  await chrome.storage.local.set({ [HISTORY_KEY]: history.slice(0, MAX_HISTORY) });
}

async function clearHistory() {
  await chrome.storage.local.set({ [HISTORY_KEY]: [] });
}

window.HistoryStore = { getHistory, addHistoryEntry, clearHistory };
