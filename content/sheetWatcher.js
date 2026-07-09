// content/sheetWatcher.js — runs on every Google Sheets page. When the open
// spreadsheet has a real name (not "Untitled spreadsheet"), offers a small
// toast asking to tag it into a GSheet Router category — no download
// required first. Also re-checks whenever the sheet gets renamed, so saving
// a fresh "Untitled spreadsheet" under a real name triggers it too.

const PROMPT_STATE_KEY = "sheetPromptState";
const MAX_PROMPTS_PER_SHEET = 3;
const TOAST_SECONDS = 10;
const RENAME_DEBOUNCE_MS = 400;

let toastShownThisLoad = false;
let renameDebounceTimer = null;

function getSpreadsheetId() {
  const match = location.pathname.match(/\/spreadsheets\/d\/([^/]+)/);
  return match ? match[1] : null;
}

function getSheetTitle() {
  // document.title is "<name> - Google Sheets" once the page has settled.
  return document.title.replace(/\s*-\s*Google Sheets\s*$/, "").trim();
}

function isUntitled(title) {
  return !title || /^Untitled spreadsheet/i.test(title);
}

async function getPromptState(id) {
  const data = await chrome.storage.local.get(PROMPT_STATE_KEY);
  return (data[PROMPT_STATE_KEY] || {})[id] || { count: 0, done: false };
}

async function updatePromptState(id, patch) {
  const data = await chrome.storage.local.get(PROMPT_STATE_KEY);
  const all = data[PROMPT_STATE_KEY] || {};
  all[id] = { ...(all[id] || { count: 0, done: false }), ...patch };
  await chrome.storage.local.set({ [PROMPT_STATE_KEY]: all });
}

async function maybeShowToast() {
  if (toastShownThisLoad) return;
  const id = getSpreadsheetId();
  if (!id) return;
  const title = getSheetTitle();
  if (isUntitled(title)) return;

  // Claimed synchronously (before any await) so two near-simultaneous calls
  // — e.g. the initial page-load check racing a rename mutation callback —
  // can't both slip past this guard and double-show/double-count.
  toastShownThisLoad = true;
  try {
    const state = await getPromptState(id);
    if (state.done || state.count >= MAX_PROMPTS_PER_SHEET) {
      toastShownThisLoad = false; // nothing actually shown — allow a later genuine rename in this load to retry
      return;
    }
    await updatePromptState(id, { count: state.count + 1 });
    showToast(id, title);
  } catch (e) {
    toastShownThisLoad = false;
  }
}

function showToast(spreadsheetId, title) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed; bottom:20px; right:20px; z-index:2147483647;";
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      .toast {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
        background: #0f766e;
        color: #fff;
        border-radius: 10px;
        padding: 14px 16px;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.28);
        width: 280px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        animation: rc-slide-in 0.2s ease-out;
      }
      @keyframes rc-slide-in {
        from { transform: translateY(12px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
      }
      .msg { font-size: 13px; line-height: 1.45; margin: 0; }
      .msg strong { font-weight: 700; }
      .row { display: flex; align-items: center; gap: 8px; }
      button {
        font: inherit;
        border: none;
        border-radius: 6px;
        padding: 6px 12px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .yes { background: #fff; color: #0f766e; flex: 1; }
      .yes:hover { background: #ccfbf1; }
      .no { background: rgba(255,255,255,0.15); color: #fff; }
      .no:hover { background: rgba(255,255,255,0.25); }
      .timer { font-size: 11px; color: rgba(255,255,255,0.75); margin-left: auto; flex-shrink: 0; }
    </style>
    <div class="toast">
      <p class="msg">✨ Tag <strong>"${title}"</strong> into a GSheet Router category?</p>
      <div class="row">
        <button class="yes" type="button">Yes</button>
        <button class="no" type="button">No</button>
        <span class="timer">10s</span>
      </div>
    </div>
  `;

  document.body.appendChild(host);

  let remaining = TOAST_SECONDS;
  const timerEl = shadow.querySelector(".timer");
  const countdown = setInterval(() => {
    remaining -= 1;
    if (timerEl) timerEl.textContent = `${remaining}s`;
    if (remaining <= 0) {
      clearInterval(countdown);
      host.remove();
    }
  }, 1000);

  shadow.querySelector(".yes").addEventListener("click", async () => {
    clearInterval(countdown);
    host.remove();
    await updatePromptState(spreadsheetId, { done: true });
    chrome.runtime.sendMessage({ type: "tagSheet", spreadsheetId, title });
  });

  shadow.querySelector(".no").addEventListener("click", () => {
    clearInterval(countdown);
    host.remove();
  });
}

// Initial check once the page (and document.title) has settled.
setTimeout(maybeShowToast, 1500);

// Google Sheets updates <title> reactively on rename, without a page reload
// — this is what catches the "just saved it with a real name" moment.
const titleEl = document.querySelector("title");
if (titleEl) {
  new MutationObserver(() => {
    clearTimeout(renameDebounceTimer);
    renameDebounceTimer = setTimeout(() => {
      toastShownThisLoad = false; // title genuinely changed — re-evaluate (still capped at MAX_PROMPTS_PER_SHEET)
      maybeShowToast();
    }, RENAME_DEBOUNCE_MS);
  }).observe(titleEl, { childList: true });
}
