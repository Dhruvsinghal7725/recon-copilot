// popup.js — small hand-rolled state machine, no framework needed for a
// popup this size. Re-render on every state change for simplicity.

const content = document.getElementById("content");

const LARGE_FILE_BYTES = 5 * 1024 * 1024;
const LARGE_FILE_ROW_CAP = 1000;
const HUGE_FILE_BYTES = 10 * 1024 * 1024;
const HUGE_FILE_ROW_CAP = 100;
const NORMAL_FILE_ROW_CAP = 50;
const PREVIEW_MAX_ROWS = 20;
const MAX_CATEGORIES = 5;
// Multi-sheet batches get checked one sheet at a time in the SAME ai call
// (not once per sheet), so cost scales with sheet count only through a small
// per-sheet row cap rather than through extra API calls.
const BATCH_SHEET_SAMPLE_ROWS = 15;

let previewOpen = true;
let previewSheetName = null; // which batch sheet the preview table shows; null = the classification sheet
let manuallyAddedThisSession = [];
let showAllCategoriesOpen = false;
let xlsxSelectedSheets = [];

let state = {
  phase: "loading", // loading | setup-required | need-file | classifying | choose-category | choose-sheet | choose-folder | review | confirm-tag | success | error
  mode: "route-file", // route-file (a downloaded file) | tag-sheet (an already-open, already-saved Google Sheet being categorized in place)
  tagSheetInfo: null, // { spreadsheetId, title } — set only in tag-sheet mode
  pendingFile: null,
  headers: [],
  rows: [],
  fileSizeBytes: 0,
  chosenSheet: null, // { id, name, tab, folderName }
  pendingPickedSheet: null,
  pendingBuffer: null,
  pendingBufferSize: 0,
  xlsxSheetNames: [],
  xlsxBatchSheets: [], // sheets currently ACTIVE for writing; >1 means "batch mode"
  xlsxBatchPool: [], // every sheet originally selected for this batch — lets a sheet be toggled off/back on without losing track of it
  currentXlsxSheetName: null, // the sheet whose data drove classification/preview
  classification: null,
  selectedCategories: [],
  reviewCategoryPool: [], // snapshot of selectedCategories taken on entering review — lets a category be toggled off/back on there without losing track of it
  fileSizeTier: "normal", // normal | large | huge
  error: null
};

function setState(patch) {
  state = { ...state, ...patch };
  render();
}

// Works for both a downloaded file being routed and a live Google Sheet
// being tagged in place — wherever a human-readable name is needed for AI
// prompts, the skip history entry, etc.
function currentDisplayName() {
  return state.mode === "tag-sheet" ? state.tagSheetInfo.title : state.pendingFile.filename;
}

async function init() {
  const data = await chrome.storage.local.get(["pendingFile", "pendingTagSheet"]);
  if (data.pendingTagSheet) {
    await initTagSheet(data.pendingTagSheet);
    return;
  }

  const pendingFile = data.pendingFile;
  if (!pendingFile) {
    setState({ phase: "error", error: "No file detected. Close this and try downloading again." });
    return;
  }
  setState({ pendingFile });

  const buckets = await BucketStore.getBuckets();
  if (!BucketStore.isComplete(buckets)) {
    setState({ phase: "setup-required" });
    return;
  }

  const localBuffer = await FileParse.tryFetchLocalFile(pendingFile.fullPath);
  if (localBuffer) {
    try {
      await handleBuffer(localBuffer, localBuffer.byteLength);
      return;
    } catch (e) {
      // fall through to source-URL re-fetch
    }
  }

  const buffer = await FileParse.tryFetchSource(pendingFile.sourceUrl);
  if (buffer) {
    try {
      await handleBuffer(buffer, buffer.byteLength);
      return;
    } catch (e) {
      // fall through to manual drop
    }
  }
  setState({ phase: "need-file" });
}

// Reached when a Google Sheets tab asks to tag its own (already-saved) sheet
// into a category — reuses the exact same classify → pick-categories UI as
// the downloaded-file flow, but skips destination-picking entirely (the
// destination is just the sheet that's already open) and saves straight to
// history once categories are confirmed.
async function initTagSheet(tagSheetInfo) {
  setState({ mode: "tag-sheet", tagSheetInfo });

  const buckets = await BucketStore.getBuckets();
  if (!BucketStore.isComplete(buckets)) {
    setState({ phase: "setup-required" });
    return;
  }

  try {
    const tabs = await GoogleApi.listTabs(tagSheetInfo.spreadsheetId);
    const firstTab = tabs[0] || "Sheet1";
    const values = await GoogleApi.getSheetValues(tagSheetInfo.spreadsheetId, firstTab, "A1:Z50");
    const headers = values[0] || [];
    const rows = values.slice(1);
    setState({ headers, rows, currentXlsxSheetName: firstTab, fileSizeBytes: 0 });
    await runClassification();
  } catch (e) {
    setState({ phase: "error", error: "Could not read that sheet: " + e.message });
  }
}

// XLSX workbooks can have more than one sheet — parseByExtension only ever
// read the first one, silently dropping the rest. Detect that case and let
// the user pick before parsing for real.
async function handleBuffer(buffer, sizeBytes) {
  if (state.pendingFile.extension !== "csv") {
    const sheetNames = FileParse.getXlsxSheetNames(buffer);
    if (sheetNames.length > 1) {
      xlsxSelectedSheets = [];
      setState({ phase: "choose-xlsx-sheet", pendingBuffer: buffer, pendingBufferSize: sizeBytes, xlsxSheetNames: sheetNames });
      return;
    }
  }
  await finishParsing(buffer, sizeBytes, null);
}

async function finishParsing(buffer, sizeBytes, sheetName) {
  const { headers, rows } = FileParse.parseByExtension(state.pendingFile.extension, buffer, sheetName);
  setState({ headers, rows, fileSizeBytes: sizeBytes, currentXlsxSheetName: sheetName || null });
  await runClassification();
}

function renderChooseXlsxSheet() {
  const el = document.createElement("div");
  const count = xlsxSelectedSheets.length;
  el.innerHTML = `
    <p class="section-label">This file has multiple sheets — pick which ones to route</p>
    <div class="btn-row">
      <button class="btn-ghost" id="selectAllSheetsBtn" type="button">Select all</button>
      <button class="btn-ghost" id="deselectAllSheetsBtn" type="button">Deselect all</button>
    </div>
    <div class="sheet-list" id="xlsxSheetList"></div>
    <div class="btn-row">
      <button class="btn-primary" id="continueXlsxSheetsBtn" type="button" style="flex:1" ${count === 0 ? "disabled" : ""}>
        Route ${count} sheet${count === 1 ? "" : "s"}
      </button>
    </div>
  `;

  const listEl = el.querySelector("#xlsxSheetList");
  const renderSheetList = () => {
    listEl.innerHTML = state.xlsxSheetNames
      .map((name) => {
        const checked = xlsxSelectedSheets.includes(name);
        return `<div class="sheet-item xlsx-sheet-option${checked ? " selected" : ""}" data-name="${name}"><span>${checked ? "✓ " : ""}${name}</span></div>`;
      })
      .join("");
    listEl.querySelectorAll(".xlsx-sheet-option").forEach((item) => {
      item.addEventListener("click", () => {
        const name = item.dataset.name;
        xlsxSelectedSheets = xlsxSelectedSheets.includes(name)
          ? xlsxSelectedSheets.filter((n) => n !== name)
          : [...xlsxSelectedSheets, name];
        render();
      });
    });
  };
  renderSheetList();

  el.querySelector("#selectAllSheetsBtn").addEventListener("click", () => {
    xlsxSelectedSheets = [...state.xlsxSheetNames];
    render();
  });
  el.querySelector("#deselectAllSheetsBtn").addEventListener("click", () => {
    xlsxSelectedSheets = [];
    render();
  });
  el.querySelector("#continueXlsxSheetsBtn").addEventListener("click", () => {
    if (!xlsxSelectedSheets.length) return;
    startXlsxBatch(xlsxSelectedSheets);
  });

  return el;
}

// Classify once, based on the first selected sheet — the category and
// destination you pick apply to the whole batch. Every selected sheet gets
// written into its own same-named tab in one shot at confirm time, instead
// of repeating the full category → destination wizard per sheet.
async function startXlsxBatch(selectedNames) {
  previewSheetName = null;
  setState({ xlsxBatchSheets: selectedNames, xlsxBatchPool: selectedNames });
  await finishParsing(state.pendingBuffer, state.pendingBufferSize, selectedNames[0]);
}

// ---------- rendering ----------

const PHASE_BACK = {
  "choose-sheet": "choose-category",
  "choose-folder": "choose-sheet",
  "move-to-folder": "choose-sheet",
  "review": "choose-sheet",
  "confirm-tag": "choose-category"
};

function renderBackButton(targetPhase) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "btn-ghost back-btn";
  el.textContent = "← Back";
  el.addEventListener("click", () => setState({ phase: targetPhase }));
  return el;
}

function render() {
  content.innerHTML = "";
  content.appendChild(renderFileChip());
  if (state.headers.length > 0) {
    content.appendChild(renderPreviewPanel());
  }
  if (PHASE_BACK[state.phase]) {
    content.appendChild(renderBackButton(PHASE_BACK[state.phase]));
  }

  switch (state.phase) {
    case "loading": content.appendChild(renderLoading(state.mode === "tag-sheet" ? "Reading sheet.." : "Reading download..")); break;
    case "setup-required": content.appendChild(renderSetupRequired()); break;
    case "need-file": content.appendChild(renderNeedFile()); break;
    case "choose-xlsx-sheet": content.appendChild(renderChooseXlsxSheet()); break;
    case "choose-category": content.appendChild(renderChooseCategory()); break;
    case "choose-sheet": content.appendChild(renderChooseSheet()); break;
    case "choose-folder": content.appendChild(renderChooseFolder()); break;
    case "move-to-folder": content.appendChild(renderMoveToFolder()); break;
    case "classifying": content.appendChild(renderLoading("Asking AI to classify and check for issues..")); break;
    case "review": content.appendChild(renderReview()); break;
    case "confirm-tag": content.appendChild(renderConfirmTag()); break;
    case "skip-confirm": content.appendChild(renderSkipConfirm()); break;
    case "success": content.appendChild(renderSuccess()); break;
    case "error": content.appendChild(renderError()); break;
  }
}

function renderFileChip() {
  const el = document.createElement("div");
  el.className = "file-chip";
  const isTagSheet = state.mode === "tag-sheet";
  const name = isTagSheet ? state.tagSheetInfo.title : (state.pendingFile ? state.pendingFile.filename : "...");
  const ext = isTagSheet ? "SHEET" : (state.pendingFile ? state.pendingFile.extension : "");
  const hasData = state.headers && state.headers.length > 0;
  el.innerHTML = `
    <span class="name mono" title="${name}">${name}</span>
    <span class="ext">${ext}</span>
    ${hasData ? `<button type="button" class="btn-ghost preview-toggle-btn" id="previewToggleBtn">${previewOpen ? "Hide preview" : "Preview"}</button>` : ""}
  `;
  if (hasData) {
    el.querySelector("#previewToggleBtn").addEventListener("click", () => {
      previewOpen = !previewOpen;
      render();
    });
  }
  return el;
}

function renderPreviewPanel() {
  const el = document.createElement("div");
  if (!previewOpen) return el;

  const isBatch = state.xlsxBatchPool.length > 1;
  const activeSheet = previewSheetName || state.currentXlsxSheetName;

  let headers = state.headers;
  let rows = state.rows;
  if (isBatch && activeSheet && activeSheet !== state.currentXlsxSheetName) {
    try {
      const parsed = FileParse.parseByExtension(state.pendingFile.extension, state.pendingBuffer, activeSheet);
      headers = parsed.headers;
      rows = parsed.rows;
    } catch (e) {
      // fall back to whatever's already parsed
    }
  }

  const visibleRows = rows.slice(0, PREVIEW_MAX_ROWS);
  const headerHtml = `<tr>${headers.map((h) => `<th>${h ?? ""}</th>`).join("")}</tr>`;
  const rowsHtml = visibleRows.map((r) => `<tr>${headers.map((_, i) => `<td>${r[i] ?? ""}</td>`).join("")}</tr>`).join("");

  // Every originally-selected sheet stays previewable here (not just the
  // currently-active ones) — deactivating a sheet in the batch picker
  // shouldn't also block you from looking at its data.
  const sheetSwitcherHtml = isBatch
    ? `<div class="candidate-row" style="margin-bottom:6px">${state.xlsxBatchPool
        .map((name) => `<span class="tag candidate${name === activeSheet ? " selected" : ""}" data-preview-sheet="${name}">${name}</span>`)
        .join("")}</div>`
    : "";

  el.className = "preview-table-wrap";
  el.innerHTML = `
    ${sheetSwitcherHtml}
    <div class="preview-scroll">
      <table class="preview-table">
        <thead>${headerHtml}</thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    ${rows.length > PREVIEW_MAX_ROWS ? `<p class="preview-note">Showing first ${PREVIEW_MAX_ROWS} of ${rows.length} rows.</p>` : ""}
  `;

  if (isBatch) {
    el.querySelectorAll("[data-preview-sheet]").forEach((chip) => {
      chip.addEventListener("click", () => {
        previewSheetName = chip.dataset.previewSheet;
        render();
      });
    });
  }

  return el;
}

function renderLoading(label) {
  const el = document.createElement("div");
  el.className = "center";
  el.innerHTML = `<span class="spinner"></span><span>${label}</span>`;
  return el;
}

function renderSetupRequired() {
  const el = document.createElement("div");
  el.innerHTML = `
    <p>Set up at least 5 file categories before Recon Copilot can route files.</p>
    <div class="btn-row">
      <button class="btn-primary" id="openOptionsBtn" style="flex:1">Open setup</button>
    </div>
  `;
  el.querySelector("#openOptionsBtn").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
  return el;
}

function renderNeedFile() {
  const el = document.createElement("div");
  el.innerHTML = `
    <div class="dropzone" id="dropzone">
      <div>Couldn't re-read the file from its source link.</div>
      <div style="margin-top:6px">Drag <strong>${state.pendingFile.filename}</strong> here, or</div>
    </div>
    <div class="btn-row">
      <button class="btn-secondary" id="browseBtn" style="flex:1">Browse for file</button>
      <button class="btn-ghost btn-skip" id="skipBtn" type="button">Skip</button>
    </div>
    <input type="file" id="fileInput" accept=".csv,.xlsx,.xls" style="display:none" />
  `;

  const dropzone = el.querySelector("#dropzone");
  const fileInput = el.querySelector("#fileInput");

  ["dragenter", "dragover"].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add("hover"); })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove("hover"); })
  );
  dropzone.addEventListener("drop", async (e) => {
    const file = e.dataTransfer.files[0];
    if (file) await handleManualFile(file);
  });

  el.querySelector("#browseBtn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (file) await handleManualFile(file);
  });

  el.querySelector("#skipBtn").addEventListener("click", () => requestSkip());

  return el;
}

async function handleManualFile(file) {
  try {
    const buffer = await FileParse.readFileAsArrayBuffer(file);
    await handleBuffer(buffer, file.size);
  } catch (e) {
    setState({ phase: "error", error: "Could not parse that file: " + e.message });
  }
}

// Re-parses every batch sheet from the already-downloaded buffer (cheap —
// no network) and caps each to BATCH_SHEET_SAMPLE_ROWS, so the AI call below
// sees a slice of every sheet instead of only the first one.
function gatherBatchSheetSamples() {
  return state.xlsxBatchSheets.map((name) => {
    const parsed = FileParse.parseByExtension(state.pendingFile.extension, state.pendingBuffer, name);
    return { name, headers: parsed.headers, sampleRows: parsed.rows.slice(0, BATCH_SHEET_SAMPLE_ROWS) };
  });
}

async function runClassification() {
  manuallyAddedThisSession = [];
  showAllCategoriesOpen = false;
  setState({ phase: "classifying", selectedCategories: [] });
  const isHugeFile = state.fileSizeBytes > HUGE_FILE_BYTES;
  const isLargeFile = state.fileSizeBytes > LARGE_FILE_BYTES;
  const fileSizeTier = isHugeFile ? "huge" : (isLargeFile ? "large" : "normal");
  const isBatch = state.xlsxBatchPool.length > 1;
  // Always cap what's sent to the AI — classification and anomaly-spotting
  // don't need the whole file, and every uncapped row is wasted tokens.
  const rowCap = isHugeFile ? HUGE_FILE_ROW_CAP : (isLargeFile ? LARGE_FILE_ROW_CAP : NORMAL_FILE_ROW_CAP);
  try {
    const categories = await BucketStore.getBuckets();
    // A batch still costs exactly one AI call — every sheet's (capped) sample
    // rides along in the same prompt instead of checking only the first sheet
    // or firing one call per sheet.
    const classification = isBatch
      ? await AiClassify.classifyFile({
          filename: currentDisplayName(),
          sheets: gatherBatchSheetSamples(),
          categories
        })
      : await AiClassify.classifyFile({
          filename: currentDisplayName(),
          headers: state.headers,
          sampleRows: state.rows.slice(0, rowCap),
          categories
        });
    setState({ classification, fileSizeTier, phase: "choose-category" });
  } catch (e) {
    // AI classification is a nice-to-have — don't block the core flow if it fails
    setState({
      classification: {
        candidates: [{ category: "other", confidence: 0 }],
        newCategorySuggestions: [],
        anomalies: [],
        summary: ["AI classification unavailable — you can still route the file manually."]
      },
      fileSizeTier,
      phase: "choose-category"
    });
  }
}

// The leading checkmark is always in the markup (just hidden via opacity when
// unselected) so toggling selection never changes the chip's rendered width —
// an actual width change here reflows every sibling chip in the wrapped row.
function categoryChipHtml(name, label, kind, extraAttrs) {
  const selected = state.selectedCategories.includes(name);
  return `<span class="tag candidate${selected ? " selected" : ""}" data-kind="${kind}" data-category="${name}" ${extraAttrs || ""}><span class="check">✓</span>${label}</span>`;
}

// A confidence-scored category shown as a fill meter instead of plain text —
// the bar fills to match %, and hovering shows the exact number as a tooltip.
function meterChipHtml(name, confidence) {
  const pct = Math.round((confidence || 0) * 100);
  const selected = state.selectedCategories.includes(name);
  return `<div class="meter-chip${selected ? " selected" : ""}" data-kind="existing" data-category="${name}" title="${pct}% match" style="--fill:${pct}%">
    <span class="meter-label"><span class="check">✓</span>${name}</span>
  </div>`;
}

const ANOMALY_KEYWORDS = ["duplicate", "blank", "zero", "missing", "mismatch", "not genuine", "gap", "large file"];

function highlightKeywords(text) {
  let out = text;
  ANOMALY_KEYWORDS.forEach((kw) => {
    out = out.replace(new RegExp(`(${kw})`, "gi"), "<strong>$1</strong>");
  });
  return out;
}

function renderChooseCategory() {
  const c = state.classification;
  const el = document.createElement("div");

  const existing = (c.candidates || []).slice(0, 3);
  const freshWithIndex = (c.newCategorySuggestions || [])
    .slice(0, 2)
    .map((cand, i) => ({ ...cand, i }))
    .filter((cand) => !manuallyAddedThisSession.some((n) => n.toLowerCase() === cand.name.toLowerCase()));
  const manualNames = manuallyAddedThisSession.filter(
    (name) => !existing.some((cand) => cand.category.trim().toLowerCase() === name.trim().toLowerCase())
  );

  const sizeMB = (state.fileSizeBytes / (1024 * 1024)).toFixed(1);
  const isBatch = state.xlsxBatchPool.length > 1;
  const batchWarningHtml = isBatch
    ? `<div class="anomaly low">ℹ <strong>Batch of ${state.xlsxBatchPool.length} sheets</strong> (${state.xlsxBatchPool.join(", ")}) — checked all of them, sampling the first ${BATCH_SHEET_SAMPLE_ROWS} rows of each to limit AI usage. The category and destination you pick apply to all of them.</div>`
    : "";
  // The per-sheet sample cap above already limits batch cost, independent of
  // overall file size — the size-tier row-cap warning below only applies to
  // the (single-sheet) non-batch path, so it'd be misleading to show both.
  const sizeWarningHtml = isBatch ? "" : state.fileSizeTier === "huge"
    ? `<div class="anomaly high">⚠ <strong>Large file</strong> (${sizeMB} MB) — AI sampled only the first ${HUGE_FILE_ROW_CAP} of many rows. Suggestions may be unreliable; verify manually or pick a category yourself.</div>`
    : state.fileSizeTier === "large"
    ? `<div class="anomaly medium">⚠ <strong>Large file</strong> (${sizeMB} MB) — AI sampled only the first ${LARGE_FILE_ROW_CAP} rows. Please double-check the rest manually.</div>`
    : "";

  const leadingWarnings = batchWarningHtml + sizeWarningHtml;
  const anomaliesHtml = leadingWarnings + ((c.anomalies || [])
    .map((a) => `<div class="anomaly ${a.severity}">⚠ ${a.sheet ? `<strong>[${a.sheet}]</strong> ` : ""}${highlightKeywords(a.issue)}</div>`)
    .join("") || (leadingWarnings ? "" : `<div class="anomaly low">No anomalies detected</div>`));

  const existingHtml = existing.map((cand) => meterChipHtml(cand.category, cand.confidence)).join("");
  const freshHtml = freshWithIndex
    .map((cand) => `<span class="tag candidate new" data-kind="new" data-index="${cand.i}">+ ${cand.name}</span>`)
    .join("");
  const manualHtml = manualNames
    .map((name) => categoryChipHtml(name, name, "existing"))
    .join("");

  // Always rendered as bullets — a single-sheet file usually gets just one,
  // a multi-sheet batch gets one per sheet, but the format stays consistent
  // either way instead of switching between a paragraph and a list.
  const summaryPoints = Array.isArray(c.summary) ? c.summary.filter(Boolean) : (c.summary ? [c.summary] : []);
  const summaryHtml = summaryPoints.length
    ? `<p class="ai-summary-label">✨ What this contains</p><ul class="ai-summary-list">${summaryPoints.map((s) => `<li>${s}</li>`).join("")}</ul>`
    : "";

  el.innerHTML = `
    <div class="two-col">
      <div class="col">
        <div class="ai-summary-box">${summaryHtml}</div>
        <div class="summary-box">
          <p class="section-label">Checks</p>
          ${anomaliesHtml}
        </div>
      </div>
      <div class="col">
        <div class="summary-box">
          <p class="section-label">Pick up to ${MAX_CATEGORIES} categories</p>
          ${existingHtml ? `<p class="subsection-label">Suggested</p><div class="candidate-row">${existingHtml}</div>` : ""}
          ${freshHtml ? `<p class="subsection-label">New idea</p><div class="candidate-row">${freshHtml}</div>` : ""}
          ${manualHtml ? `<p class="subsection-label">Added</p><div class="candidate-row">${manualHtml}</div>` : ""}
          <div id="usageSuggestions"></div>
          <div class="btn-row" style="margin-top:8px">
            <button class="btn-ghost" id="showAllCategoriesBtn" type="button">${showAllCategoriesOpen ? "Hide other categories" : "Show all categories"}</button>
            <button class="btn-ghost" id="newCategoryBtn" type="button">+ New category</button>
          </div>
          <div id="allCategoriesList" class="candidate-row" style="margin-top:8px; display:${showAllCategoriesOpen ? "flex" : "none"}"></div>
          <div id="categoryPickStatus" class="error-text"></div>
        </div>
      </div>
    </div>
    <div class="btn-row">
      <button class="btn-primary" id="continueCategoryBtn" type="button" style="flex:1" ${state.selectedCategories.length === 0 ? "disabled" : ""}>
        Continue (${state.selectedCategories.length}/${MAX_CATEGORIES} selected)
      </button>
      <button class="btn-ghost btn-skip" id="skipCategoryBtn" type="button">${state.mode === "tag-sheet" ? "Not now" : "Skip this file"}</button>
    </div>
  `;

  el.querySelectorAll('.candidate[data-kind="existing"], .meter-chip').forEach((chip) => {
    chip.addEventListener("click", () => toggleCategorySelection(chip.dataset.category, el));
  });
  el.querySelectorAll('.candidate[data-kind="new"]').forEach((chip) => {
    const cand = freshWithIndex.find((f) => f.i === Number(chip.dataset.index));
    chip.addEventListener("click", DomUtils.guardClick(chip, () => confirmNewCategory(cand, el)));
  });

  const alreadyShown = [...existing.map((cand) => cand.category), ...manualNames];
  loadUsageSuggestions(el.querySelector("#usageSuggestions"), el, alreadyShown);

  if (showAllCategoriesOpen) {
    populateAllCategoriesList(el, existing);
  }

  el.querySelector("#showAllCategoriesBtn").addEventListener("click", () => {
    showAllCategoriesOpen = !showAllCategoriesOpen;
    render();
  });

  const newCategoryBtn = el.querySelector("#newCategoryBtn");
  const newCategoryBtnDefaultText = newCategoryBtn.textContent;
  newCategoryBtn.addEventListener("click", DomUtils.guardClick(newCategoryBtn, async () => {
    let suggestion = freshWithIndex[0];
    if (!suggestion) {
      newCategoryBtn.textContent = "Thinking...";
      suggestion = await AiClassify.suggestCategoryFromFile({
        filename: currentDisplayName(),
        headers: state.headers,
        sampleRows: state.rows.slice(0, 50)
      });
      newCategoryBtn.textContent = newCategoryBtnDefaultText;
    }
    showManualCategoryForm(el, suggestion);
  }));
  el.querySelector("#skipCategoryBtn").addEventListener("click", () => requestSkip());
  el.querySelector("#continueCategoryBtn").addEventListener("click", () => {
    if (state.selectedCategories.length === 0) return;
    // Tagging an already-open sheet has no destination to pick — the
    // destination is that sheet itself — so it skips straight to a final
    // confirm screen instead of choose-sheet/choose-folder/review.
    if (state.mode === "tag-sheet") {
      setState({ reviewCategoryPool: state.selectedCategories.slice(), phase: "confirm-tag" });
    } else {
      setState({ phase: "choose-sheet" });
    }
  });

  return el;
}

function showManualCategoryForm(el, aiSuggestion) {
  if (el.querySelector("#manualCategoryForm")) return;

  const form = document.createElement("div");
  form.id = "manualCategoryForm";
  form.className = "mini-form";
  form.innerHTML = `
    <p class="mini-form-title">New category</p>
    ${aiSuggestion ? `<p style="margin:0; font-size:11px; color:var(--muted)">Pre-filled from the AI's suggestion for this file — edit as needed.</p>` : ""}
    <input type="text" id="manualCategoryName" placeholder="Category name" value="${aiSuggestion ? aiSuggestion.name : ""}" autocomplete="off" />
    <textarea id="manualCategoryDescription" placeholder="What makes a file belong here?" rows="2">${aiSuggestion ? aiSuggestion.description : ""}</textarea>
    <div class="btn-row">
      <button class="btn-primary" id="confirmManualCategoryBtn" type="button" style="flex:1">Add &amp; select</button>
      <button class="btn-ghost" id="cancelManualCategoryBtn" type="button">Cancel</button>
    </div>
  `;
  // Inserted below the whole two-col grid (not inside the narrow categories
  // column it was triggered from) so the name/description fields have the
  // full popup width to breathe instead of being squeezed into ~half of it.
  el.querySelector(".two-col").insertAdjacentElement("afterend", form);

  const confirmBtn = form.querySelector("#confirmManualCategoryBtn");
  form.querySelector("#cancelManualCategoryBtn").addEventListener("click", () => form.remove());
  confirmBtn.addEventListener("click", DomUtils.guardClick(confirmBtn, async () => {
    const name = form.querySelector("#manualCategoryName").value.trim();
    const description = form.querySelector("#manualCategoryDescription").value.trim();
    if (!name || !description) {
      el.querySelector("#categoryPickStatus").textContent = "Both a name and a description are required.";
      return;
    }
    // Don't remove the form yet — if the AI check fails, the user needs it
    // still there (with their text intact) so they can edit and resubmit.
    // On success, the whole screen re-renders anyway, discarding it then.
    await confirmNewCategory({ name, description }, el);
  }));
}

async function populateAllCategoriesList(el, existing) {
  const listEl = el.querySelector("#allCategoriesList");
  const saved = await BucketStore.getBuckets();
  const shownNames = new Set([
    ...existing.map((cand) => cand.category.trim().toLowerCase()),
    ...manuallyAddedThisSession.map((n) => n.trim().toLowerCase())
  ]);
  const remaining = saved.filter((b) => !shownNames.has(b.name.trim().toLowerCase()));
  if (!remaining.length) {
    listEl.innerHTML = `<span style="color:var(--muted); font-size:12px">No other categories saved.</span>`;
    return;
  }
  listEl.innerHTML = remaining.map((b) => categoryChipHtml(b.name, b.name, "existing")).join("");
  listEl.querySelectorAll(".candidate").forEach((chip) => {
    chip.addEventListener("click", () => toggleCategorySelection(chip.dataset.category, el));
  });
}

async function loadUsageSuggestions(container, el, alreadyShown) {
  try {
    const history = await HistoryStore.getHistory();
    const counts = {};
    const lastUsedOrder = []; // distinct category names, most recent first
    const seenForOrder = new Set();

    [...history]
      .sort((a, b) => b.timestamp - a.timestamp)
      .forEach((h) => {
        const cats = h.categories || (h.fileType ? [h.fileType] : []);
        cats.forEach((c) => {
          counts[c] = (counts[c] || 0) + 1;
          if (!seenForOrder.has(c)) {
            seenForOrder.add(c);
            lastUsedOrder.push(c);
          }
        });
      });

    const excludeSet = new Set(alreadyShown.map((n) => n.trim().toLowerCase()));
    const mostUsedNames = Object.entries(counts)
      .filter(([name]) => !excludeSet.has(name.trim().toLowerCase()))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name]) => name);
    const lastUsedNames = lastUsedOrder
      .filter((name) => !excludeSet.has(name.trim().toLowerCase()))
      .slice(0, 3);

    const mostUsedHtml = mostUsedNames.map((name) => categoryChipHtml(name, name, "existing")).join("");
    const lastUsedHtml = lastUsedNames.map((name) => categoryChipHtml(name, name, "existing")).join("");

    container.innerHTML = `
      ${mostUsedHtml ? `<p class="subsection-label">Most used</p><div class="candidate-row">${mostUsedHtml}</div>` : ""}
      ${lastUsedHtml ? `<p class="subsection-label">Last used</p><div class="candidate-row">${lastUsedHtml}</div>` : ""}
    `;
    container.querySelectorAll(".candidate").forEach((chip) => {
      chip.addEventListener("click", () => toggleCategorySelection(chip.dataset.category, el));
    });
  } catch (e) {
    container.innerHTML = "";
  }
}

function toggleCategorySelection(name, el) {
  const alreadySelected = state.selectedCategories.includes(name);
  if (!alreadySelected && state.selectedCategories.length >= MAX_CATEGORIES) {
    const status = el && el.querySelector("#categoryPickStatus");
    if (status) status.textContent = `You can select up to ${MAX_CATEGORIES} categories.`;
    return;
  }
  // Once picked (from anywhere — top suggestions, "show all", or newly
  // created), it belongs in the persistent top pool so it stops showing up
  // in "Show all categories" as a separate, easy-to-duplicate entry.
  if (!manuallyAddedThisSession.some((n) => n.toLowerCase() === name.toLowerCase())) {
    manuallyAddedThisSession.push(name);
  }
  const next = alreadySelected
    ? state.selectedCategories.filter((n) => n !== name)
    : [...state.selectedCategories, name];
  setState({ selectedCategories: next });
}

async function confirmNewCategory(candidate, el) {
  const status = el.querySelector("#categoryPickStatus");
  status.textContent = "Checking...";

  const saved = await BucketStore.getBuckets();
  const exactMatch = saved.find((b) => b.name.trim().toLowerCase() === candidate.name.trim().toLowerCase());
  if (exactMatch) {
    status.innerHTML = `⚠ You already have a category named "${exactMatch.name}". `;
    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "btn-ghost";
    useBtn.textContent = `Use "${exactMatch.name}"`;
    useBtn.addEventListener("click", () => toggleCategorySelection(exactMatch.name, el));
    status.appendChild(useBtn);
    return;
  }

  const check = await AiClassify.checkCategory({ name: candidate.name, description: candidate.description, existingCategories: saved });
  if (!check.valid || check.duplicateOf) {
    status.innerHTML = `⚠ ${check.reason || "This looks like it overlaps with an existing category."} `;
    if (check.duplicateOf) {
      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "btn-ghost";
      useBtn.textContent = `Use "${check.duplicateOf}" instead`;
      useBtn.addEventListener("click", () => toggleCategorySelection(check.duplicateOf, el));
      status.appendChild(useBtn);
    }
    const forceBtn = document.createElement("button");
    forceBtn.type = "button";
    forceBtn.className = "btn-ghost";
    forceBtn.textContent = "Add anyway";
    forceBtn.addEventListener("click", DomUtils.guardClick(forceBtn, () => finalizeNewCategory(candidate, el)));
    status.appendChild(forceBtn);
    return;
  }
  await finalizeNewCategory(candidate, el);
}

async function finalizeNewCategory(candidate, el) {
  const saved = await BucketStore.getBuckets();
  saved.push({ name: candidate.name, description: candidate.description });
  await BucketStore.setBuckets(saved);
  if (!manuallyAddedThisSession.includes(candidate.name)) manuallyAddedThisSession.push(candidate.name);
  toggleCategorySelection(candidate.name, el);
}

function extractSheetIdFromLink(link) {
  const m = link && link.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : null;
}

function entryCategories(h) {
  return h.categories || (h.fileType ? [h.fileType] : []);
}

async function loadQuickPicks(container) {
  try {
    const history = await HistoryStore.getHistory();
    const seenNames = new Set();
    const usedForCategory = [];
    for (const h of history) {
      const cats = entryCategories(h);
      const matchedCategory = cats.find((c) => state.selectedCategories.includes(c));
      if (matchedCategory && h.sheetName && h.link && !seenNames.has(h.sheetName)) {
        const id = extractSheetIdFromLink(h.link);
        if (id) {
          usedForCategory.push({ id, name: h.sheetName, matchedCategory });
          seenNames.add(h.sheetName);
        }
      }
      if (usedForCategory.length >= 2) break;
    }

    let recent = [];
    try {
      recent = (await GoogleApi.searchSheets("", 6)).filter((r) => !seenNames.has(r.name)).slice(0, 2);
    } catch (e) {
      // Drive not connected yet — quick picks just won't include recent sheets
    }

    container.innerHTML = "";
    usedForCategory.forEach((s) => {
      const item = document.createElement("div");
      item.className = "sheet-item";
      item.innerHTML = `<span>${s.name}</span><span class="meta">Used for ${s.matchedCategory}</span>`;
      item.addEventListener("click", () => pickExistingSheet(s));
      container.appendChild(item);
    });
    recent.forEach((r) => {
      const item = document.createElement("div");
      item.className = "sheet-item";
      item.innerHTML = `<span>${r.name}</span><span class="meta">Recently modified</span>`;
      item.addEventListener("click", () => pickExistingSheet(r));
      container.appendChild(item);
    });
    if (!usedForCategory.length && !recent.length) {
      container.innerHTML = `<span style="color:var(--muted); font-size:12px">No suggestions yet — search below or create new.</span>`;
    }
  } catch (e) {
    container.innerHTML = `<span style="color:var(--muted); font-size:12px">Could not load suggestions.</span>`;
  }
}

// `interactive` (only passed true from the review screen) renders every
// category from the snapshot taken on entering review — including ones the
// user has since toggled off — so a toggled-off category stays visible
// (dimmed) and can be turned back on, instead of vanishing for good.
function renderCategoryBanner(interactive) {
  const pool = interactive ? state.reviewCategoryPool : state.selectedCategories;
  const chips = pool
    .map((name) => {
      if (!interactive) return `<span class="tag" style="margin:2px 4px 2px 0">${name}</span>`;
      const active = state.selectedCategories.includes(name);
      return `<span class="tag tag-toggle${active ? "" : " inactive"}" data-category="${name}" style="margin:2px 4px 2px 0">${name}</span>`;
    })
    .join("");
  const hint = interactive
    ? `<p class="category-banner-hint">Click a category to include/exclude it from this file — at least one must stay active.</p>`
    : "";
  return `<div class="category-banner${interactive ? " has-hint" : ""}">Categories: ${chips}</div>${hint}`;
}

function wireCategoryBannerToggle(el) {
  el.querySelectorAll(".tag-toggle").forEach((chip) => {
    chip.addEventListener("click", () => {
      const name = chip.dataset.category;
      const active = state.selectedCategories.includes(name);
      if (active && state.selectedCategories.length <= 1) return; // always keep at least one
      const next = active
        ? state.selectedCategories.filter((n) => n !== name)
        : [...state.selectedCategories, name];
      setState({ selectedCategories: next });
    });
  });
}

function renderChooseSheet() {
  const el = document.createElement("div");
  const isBatch = state.xlsxBatchPool.length > 1;
  const batchChipsHtml = isBatch
    ? `<div class="summary-box">
        <p class="section-label">Sheets in this batch (click to include/exclude — at least one must stay active)</p>
        <div class="candidate-row" id="batchSheetChips"></div>
      </div>`
    : "";
  el.innerHTML = `
    ${renderCategoryBanner()}
    ${batchChipsHtml}
    <button class="btn-primary btn-create-sheet" id="createBtn" type="button">✨ Create new sheet</button>
    <div class="two-col">
      <div class="col">
        <div class="summary-box">
          <p class="section-label">📌 Quick picks</p>
          <div class="sheet-list" id="quickPicks"><div class="skeleton-line"></div><div class="skeleton-line"></div></div>
        </div>
      </div>
      <div class="col">
        <div class="summary-box">
          <p class="section-label">🔍 Search existing sheets</p>
          <input type="text" id="searchInput" placeholder="Search your Google Sheets..." autocomplete="off" />
          <div class="sheet-list" id="sheetList"></div>
          <div id="searchError" class="error-text"></div>
        </div>
      </div>
    </div>
    <div class="btn-row">
      <button class="btn-ghost btn-skip" id="skipBtn2" type="button">Skip</button>
    </div>
  `;

  if (isBatch) {
    const chipContainer = el.querySelector("#batchSheetChips");
    // Every sheet from the original selection stays visible here — toggling
    // one off only takes it out of xlsxBatchSheets (the active/write list),
    // it never disappears from xlsxBatchPool, so it can always be turned
    // back on instead of being lost for good.
    chipContainer.innerHTML = state.xlsxBatchPool
      .map((name) => {
        const active = state.xlsxBatchSheets.includes(name);
        return `<span class="tag candidate tag-toggle${active ? " selected" : " inactive"}" data-batch-sheet="${name}"><span class="check">✓</span>${name}</span>`;
      })
      .join("");
    chipContainer.querySelectorAll("[data-batch-sheet]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const name = chip.dataset.batchSheet;
        const active = state.xlsxBatchSheets.includes(name);
        if (active && state.xlsxBatchSheets.length <= 1) return; // always keep at least one active
        const next = active
          ? state.xlsxBatchSheets.filter((n) => n !== name)
          : state.xlsxBatchPool.filter((n) => n === name || state.xlsxBatchSheets.includes(n));
        setState({ xlsxBatchSheets: next });
      });
    });
  }

  loadQuickPicks(el.querySelector("#quickPicks"));

  const searchInput = el.querySelector("#searchInput");
  const sheetList = el.querySelector("#sheetList");
  const errorBox = el.querySelector("#searchError");

  let debounceTimer;
  const runSearch = async (q) => {
    try {
      const results = await GoogleApi.searchSheets(q, 8);
      sheetList.innerHTML = "";
      results.forEach((r) => {
        const item = document.createElement("div");
        item.className = "sheet-item";
        item.innerHTML = `<span>${r.name}</span><span class="meta mono">${new Date(r.modifiedTime).toLocaleDateString()}</span>`;
        item.addEventListener("click", () => pickExistingSheet(r));
        sheetList.appendChild(item);
      });
    } catch (e) {
      errorBox.textContent = "Google sign-in needed or search failed: " + e.message;
    }
  };

  searchInput.addEventListener("input", (e) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runSearch(e.target.value), 300);
  });

  // initial load: show recent sheets
  runSearch("");

  el.querySelector("#createBtn").addEventListener("click", () => setState({ phase: "choose-folder" }));
  el.querySelector("#skipBtn2").addEventListener("click", () => requestSkip());

  return el;
}

function renderChooseFolder() {
  const el = document.createElement("div");
  const suggestedTitle = state.pendingFile.filename.replace(/\.[^.]+$/, "");
  el.innerHTML = `
    ${renderCategoryBanner()}
    <div class="summary-box">
      <p class="section-label">New sheet name</p>
      <input type="text" id="newSheetTitle" value="${suggestedTitle}" autocomplete="off" />
      <p class="section-label" style="margin-top:10px">Save in</p>
      ${folderPickerHtml(`<div class="folder-chip root" id="rootOption"><span>📁 My Drive</span></div>`)}
    </div>
    <div id="folderError" class="error-text"></div>
  `;

  wireFolderPicker(el, "#folderError", (id, name) => createSheetInFolder(id, name, el));

  const rootChip = el.querySelector("#rootOption");
  rootChip.addEventListener("click", DomUtils.guardClick(rootChip, () => createSheetInFolder(null, null, el)));

  return el;
}

// Both the "new sheet" destination screen and the "move existing sheet"
// screen need the exact same folder picker (root/keep-location option, a
// nested-folder-aware "+ New folder" form, quick picks, and search) — shared
// here instead of duplicated so both screens stay in sync. `rootChipHtml` is
// the one caller-specific chip ("My Drive" vs "Keep current location"),
// rendered in its own row so it survives loadRecentFolders() re-rendering
// #recentFoldersList underneath it.
function folderPickerHtml(rootChipHtml) {
  return `
    <div class="folder-grid">${rootChipHtml}</div>
    <div class="folder-actions-row">
      <button class="btn-secondary" id="showCreateFolderBtn" type="button">+ New folder</button>
      <span class="hint-text">Tip: type a path like <code>Finance/PNL</code> to create (or reuse) nested folders in one go.</span>
    </div>
    <div id="createFolderForm" class="create-folder-form" style="display:none">
      <input type="text" id="newFolderName" placeholder="Folder name, e.g. Finance/PNL/2026" autocomplete="off" />
      <button class="btn-primary" id="confirmCreateFolderBtn" type="button">Create &amp; save here</button>
    </div>
    <p class="subsection-label" style="margin-top:12px">Quick picks</p>
    <div class="folder-grid" id="recentFoldersList"></div>
    <input type="text" id="folderSearchInput" placeholder="Search Drive folders..." style="margin-top:10px" autocomplete="off" />
    <div class="folder-grid" id="folderList"></div>
  `;
}

// Wires up everything folderPickerHtml() renders. `rootChip` (the very first
// quick-pick chip — "My Drive" or "Keep current location") is injected by the
// caller since its label/behavior differs between the two screens.
function wireFolderPicker(el, errorSelector, onPick) {
  const errorBox = el.querySelector(errorSelector);

  loadRecentFolders(el.querySelector("#recentFoldersList"), onPick);

  const searchInput = el.querySelector("#folderSearchInput");
  const folderList = el.querySelector("#folderList");

  let debounceTimer;
  const runSearch = async (q) => {
    try {
      const results = await GoogleApi.searchFolders(q, 8);
      if (!results.length) {
        folderList.innerHTML = `<span style="color:var(--muted); font-size:12px">${q ? "No matching folders." : "No folders found in your Drive yet."}</span>`;
        return;
      }
      folderList.innerHTML = results
        .map((f) => `<div class="folder-chip" data-id="${f.id}" data-name="${f.name}"><span>📁 ${f.name}</span></div>`)
        .join("");
      folderList.querySelectorAll(".folder-chip").forEach((item) => {
        item.addEventListener("click", DomUtils.guardClick(item, () => onPick(item.dataset.id, item.dataset.name)));
      });
    } catch (e) {
      errorBox.textContent = "Folder search failed: " + e.message;
    }
  };

  searchInput.addEventListener("input", (e) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runSearch(e.target.value), 300);
  });

  runSearch("");

  el.querySelector("#showCreateFolderBtn").addEventListener("click", () => {
    const form = el.querySelector("#createFolderForm");
    form.style.display = form.style.display === "none" ? "flex" : "none";
  });
  const confirmCreateFolderBtn = el.querySelector("#confirmCreateFolderBtn");
  confirmCreateFolderBtn.addEventListener("click", DomUtils.guardClick(confirmCreateFolderBtn, async () => {
    const name = el.querySelector("#newFolderName").value.trim();
    if (!name) {
      errorBox.textContent = "Enter a folder name.";
      return;
    }
    try {
      await createFolderOrUseExisting(name, errorBox, onPick);
    } catch (e) {
      errorBox.textContent = "Could not create folder: " + e.message;
    }
  }));
}

// Drive happily creates multiple folders with the same name — check first so
// "+ New folder" doesn't quietly produce duplicates when one already exists.
// A "/" in the name creates (or reuses) a nested chain, e.g. "Finance/PNL/2026".
async function createFolderOrUseExisting(name, errorBox, onReady) {
  if (name.includes("/")) {
    const folder = await GoogleApi.resolveFolderPath(name);
    await onReady(folder.id, folder.name);
    return;
  }

  const matches = await GoogleApi.searchFolders(name, 5);
  const exact = matches.find((f) => f.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (exact) {
    errorBox.innerHTML = `A folder named "${exact.name}" already exists. `;
    const useBtn = document.createElement("button");
    useBtn.type = "button";
    useBtn.className = "btn-ghost";
    useBtn.textContent = "Use it";
    useBtn.addEventListener("click", DomUtils.guardClick(useBtn, () => onReady(exact.id, exact.name)));
    errorBox.appendChild(useBtn);
    const createAnywayBtn = document.createElement("button");
    createAnywayBtn.type = "button";
    createAnywayBtn.className = "btn-ghost";
    createAnywayBtn.textContent = "Create a new one anyway";
    createAnywayBtn.addEventListener("click", DomUtils.guardClick(createAnywayBtn, async () => {
      const folder = await GoogleApi.createFolder(name);
      await onReady(folder.id, folder.name);
    }));
    errorBox.appendChild(createAnywayBtn);
    return;
  }
  const folder = await GoogleApi.createFolder(name);
  await onReady(folder.id, folder.name);
}

async function loadRecentFolders(container, onPick) {
  try {
    const folders = await GoogleApi.recentFolders(3);
    if (!folders.length) {
      container.innerHTML = "";
      return;
    }
    container.innerHTML = folders
      .map((f) => `<div class="folder-chip recent-folder" data-id="${f.id}" data-name="${f.name}"><span>📁 ${f.name}</span><span class="meta">Recent</span></div>`)
      .join("");
    container.querySelectorAll(".recent-folder").forEach((item) => {
      item.addEventListener("click", DomUtils.guardClick(item, () => onPick(item.dataset.id, item.dataset.name)));
    });
  } catch (e) {
    container.innerHTML = ""; // Drive not connected yet — quick picks just won't show
  }
}

async function createSheetInFolder(folderId, folderName, el) {
  const errorBox = el.querySelector("#folderError");
  const title = el.querySelector("#newSheetTitle").value.trim();
  if (!title) {
    errorBox.textContent = "Please enter a name for the new sheet.";
    return;
  }
  try {
    const sheet = await GoogleApi.createSheet(title);
    if (folderId) {
      await GoogleApi.moveFileToFolder(sheet.id, folderId);
    }
    chooseExistingSheet({ id: sheet.id, name: sheet.name }, sheet.tab, folderName);
  } catch (e) {
    errorBox.textContent = "Could not create sheet: " + e.message;
  }
}

function pickExistingSheet(sheet) {
  setState({ pendingPickedSheet: sheet, phase: "move-to-folder" });
}

function renderMoveToFolder() {
  const el = document.createElement("div");
  const sheet = state.pendingPickedSheet;
  el.innerHTML = `
    ${renderCategoryBanner()}
    <div class="summary-box">
      <p class="section-label">Move "${sheet.name}" to a folder?</p>
      ${folderPickerHtml(`<div class="folder-chip root" id="keepLocationOption"><span>Keep current location</span></div>`)}
    </div>
    <div id="folderError" class="error-text"></div>
  `;

  wireFolderPicker(el, "#folderError", async (id, name) => {
    const errorBox = el.querySelector("#folderError");
    try {
      await GoogleApi.moveFileToFolder(sheet.id, id);
      chooseExistingSheet(sheet, null, name);
    } catch (e) {
      errorBox.textContent = "Could not move sheet: " + e.message;
    }
  });

  el.querySelector("#keepLocationOption").addEventListener("click", () => chooseExistingSheet(sheet, null, null));

  return el;
}

function chooseExistingSheet(sheet, defaultTab, folderName) {
  setState({
    chosenSheet: { id: sheet.id, name: sheet.name, tab: defaultTab || null, folderName: folderName || null },
    reviewCategoryPool: state.selectedCategories.slice(),
    phase: "review"
  });
}

// Tag-sheet mode's equivalent of renderReview() — no destination to review
// since the sheet is already open, so this is just a final category check
// before writing the history entry that ties the categories to it.
function renderConfirmTag() {
  const el = document.createElement("div");
  el.innerHTML = `
    <div class="summary-box">
      ${renderCategoryBanner(true)}
      <p style="margin:0; font-size:12px; color:var(--muted)">This tags <strong>${state.tagSheetInfo.title}</strong> with the categories above — nothing gets written into the sheet itself.</p>
    </div>
    <div class="btn-row">
      <button class="btn-primary" id="confirmTagBtn" type="button">Tag this sheet</button>
    </div>
    <div id="tagError" class="error-text"></div>
  `;

  wireCategoryBannerToggle(el);

  const confirmBtn = el.querySelector("#confirmTagBtn");
  const confirmBtnDefaultText = confirmBtn.textContent;
  confirmBtn.addEventListener("click", DomUtils.guardClick(confirmBtn, async () => {
    confirmBtn.textContent = "Tagging...";
    try {
      await confirmTagSheet();
    } catch (err) {
      el.querySelector("#tagError").textContent = err.message;
      confirmBtn.textContent = confirmBtnDefaultText;
    }
  }));

  return el;
}

async function confirmTagSheet() {
  const { spreadsheetId, title } = state.tagSheetInfo;
  const link = GoogleApi.sheetLink(spreadsheetId);
  await HistoryStore.addHistoryEntry({
    filename: title,
    sheetName: title,
    tabName: state.currentXlsxSheetName || null,
    folderName: null,
    link,
    categories: state.selectedCategories,
    anomalyCount: (state.classification.anomalies || []).length,
    status: "routed"
  });
  setState({ phase: "success", link });
  setTimeout(() => window.close(), 4000);
}

function renderReview() {
  const c = state.classification || {};
  const el = document.createElement("div");

  const isBatch = state.xlsxBatchPool.length > 1;
  const tabSectionHtml = isBatch
    ? `<p class="section-label" style="margin-top:10px">Tabs to create/use</p><p style="margin:0; font-size:12px; color:var(--muted)">${state.xlsxBatchSheets.join(", ")}</p>`
    : `<p class="section-label" style="margin-top:10px">Tab name</p><input type="text" id="tabName" value="${state.currentXlsxSheetName || c.suggestedTabName || "Sheet1"}" autocomplete="off" />`;

  el.innerHTML = `
    <div class="summary-box">
      ${renderCategoryBanner(true)}
      ${tabSectionHtml}
    </div>
    <div class="btn-row">
      <button class="btn-primary" id="confirmBtn">Add to ${state.chosenSheet.name}</button>
    </div>
    <div id="reviewError" class="error-text"></div>
  `;

  wireCategoryBannerToggle(el);

  el.querySelector("#confirmBtn").addEventListener("click", async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = "Adding...";
    const tabInput = el.querySelector("#tabName");
    const tabName = tabInput ? (tabInput.value.trim() || "Sheet1") : null;
    try {
      await confirmAppend(tabName, (progress) => {
        btn.textContent = progress;
      });
    } catch (err) {
      el.querySelector("#reviewError").textContent = err.message;
      btn.disabled = false;
      btn.textContent = `Add to ${state.chosenSheet.name}`;
    }
  });

  return el;
}

const APPEND_BATCH_SIZE = 2000; // keeps each Sheets API request well under its payload limit

async function appendRowsInBatches(spreadsheetId, tabName, headers, rows, onProgress) {
  const allRows = [headers, ...rows];
  const totalBatches = Math.ceil(allRows.length / APPEND_BATCH_SIZE);
  for (let i = 0; i < allRows.length; i += APPEND_BATCH_SIZE) {
    await GoogleApi.appendRows(spreadsheetId, tabName, allRows.slice(i, i + APPEND_BATCH_SIZE));
    if (onProgress && totalBatches > 1) onProgress(Math.floor(i / APPEND_BATCH_SIZE) + 1, totalBatches);
  }
}

// tabName is null when routing a multi-sheet batch — each sheet gets a tab
// named after itself instead of one shared name.
async function confirmAppend(tabName, onProgress) {
  const { id: spreadsheetId, name: sheetName } = state.chosenSheet;
  // Based on the original pool, not the currently-active count — if the
  // batch was toggled down to a single active sheet, state.headers/rows
  // still reflect xlsxBatchPool[0] (whichever sheet drove classification),
  // which may not be the one still active. Always re-parse per sheet name
  // here so the right sheet's data gets written regardless.
  const isBatch = state.xlsxBatchPool.length > 1;
  const sheetsToWrite = isBatch ? state.xlsxBatchSheets : [null];

  const existingTabs = await GoogleApi.listTabs(spreadsheetId);
  let link = GoogleApi.sheetLink(spreadsheetId);

  for (let s = 0; s < sheetsToWrite.length; s++) {
    const excelSheetName = sheetsToWrite[s];
    let headers, rows, targetTab;
    if (excelSheetName) {
      const parsed = FileParse.parseByExtension(state.pendingFile.extension, state.pendingBuffer, excelSheetName);
      headers = parsed.headers;
      rows = parsed.rows;
      targetTab = excelSheetName;
      if (onProgress) onProgress(`Adding sheet ${s + 1}/${sheetsToWrite.length} ("${excelSheetName}")...`);
    } else {
      headers = state.headers;
      rows = state.rows;
      targetTab = tabName;
    }

    if (!existingTabs.includes(targetTab)) {
      await GoogleApi.addTab(spreadsheetId, targetTab);
      existingTabs.push(targetTab);
    }

    await appendRowsInBatches(spreadsheetId, targetTab, headers, rows, (done, total) => {
      if (onProgress) onProgress(isBatch ? `Adding sheet ${s + 1}/${sheetsToWrite.length}... (${done}/${total})` : `Adding... (${done}/${total})`);
    });

    await HistoryStore.addHistoryEntry({
      filename: excelSheetName ? `${state.pendingFile.filename} (${excelSheetName})` : state.pendingFile.filename,
      sheetName,
      tabName: targetTab,
      folderName: state.chosenSheet.folderName || null,
      link,
      categories: state.selectedCategories,
      anomalyCount: (state.classification.anomalies || []).length,
      status: "routed"
    });
  }

  setState({ phase: "success", link });
  setTimeout(() => window.close(), 4000);
}

function renderSuccess() {
  const el = document.createElement("div");
  el.className = "success";
  const isTagSheet = state.mode === "tag-sheet";
  const batchNote = !isTagSheet && state.xlsxBatchSheets.length > 1
    ? `<p>Routed ${state.xlsxBatchSheets.length} sheets from this workbook (${state.xlsxBatchSheets.join(", ")}).</p>`
    : "";
  const headline = isTagSheet
    ? `<p>✅ Tagged <strong>${state.tagSheetInfo.title}</strong></p>`
    : `<p>✅ Added to <strong>${state.chosenSheet.name}</strong></p>`;
  el.innerHTML = `
    ${headline}
    ${batchNote}
    <p><a href="${state.link}" target="_blank">Open sheet</a></p>
    <p style="color:var(--muted); font-size:12px">This window closes automatically.</p>
  `;
  return el;
}

function renderError() {
  const el = document.createElement("div");
  el.innerHTML = `<p class="error-text">${state.error}</p>`;
  return el;
}

let skipTimer = null;
let phaseBeforeSkip = null;

// Skipping doesn't close the window immediately — mis-clicks happen, so it
// shows an undoable confirmation first and only writes the "skipped" history
// entry (and closes) if the user doesn't back out in time.
function requestSkip() {
  phaseBeforeSkip = state.phase;
  clearTimeout(skipTimer);
  setState({ phase: "skip-confirm" });
  skipTimer = setTimeout(finalizeSkip, 5000);
}

function undoSkip() {
  clearTimeout(skipTimer);
  setState({ phase: phaseBeforeSkip || "choose-category" });
}

async function finalizeSkip() {
  await HistoryStore.addHistoryEntry({
    filename: currentDisplayName(),
    sheetName: null,
    tabName: null,
    link: null,
    categories: [],
    anomalyCount: 0,
    status: "skipped"
  });
  window.close();
}

function renderSkipConfirm() {
  const el = document.createElement("div");
  el.className = "center";
  el.innerHTML = `
    <div style="text-align:center; width:100%">
      <p>${state.mode === "tag-sheet" ? "Not tagging this sheet — closing shortly." : "Skipping this file — closing shortly."}</p>
      <div class="btn-row" style="justify-content:center">
        <button class="btn-secondary" id="undoSkipBtn" type="button">Undo</button>
        <button class="btn-primary" id="closeNowBtn" type="button" style="flex:0 0 auto">Close now</button>
      </div>
    </div>
  `;
  el.querySelector("#undoSkipBtn").addEventListener("click", undoSkip);
  el.querySelector("#closeNowBtn").addEventListener("click", () => {
    clearTimeout(skipTimer);
    finalizeSkip();
  });
  return el;
}

init();
