// options.js — reads history from chrome.storage.local and renders it.
// This same file backs both the toolbar-icon popup and the full options tab.

const isPopup = chrome.extension.getViews({ type: "popup" }).includes(window);
if (isPopup) {
  document.body.classList.add("popup-mode");
  const openFullBtn = document.getElementById("openFullBtn");
  openFullBtn.style.display = "";
  openFullBtn.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
  showOpenInTabSpotlight(openFullBtn);
}

document.getElementById("guideBtn").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("tutorial.html") });
});

const POPUP_VIEW_COUNT_KEY = "popupViewCount";
const SPOTLIGHT_MAX_VIEWS = 3;

// Highlights the "Open in tab" button for a new user's first few popup
// opens, since it's easy to miss and makes the whole extension much
// easier to use (full-size dashboard vs. the cramped popup).
async function showOpenInTabSpotlight(openFullBtn) {
  const stored = await chrome.storage.local.get(POPUP_VIEW_COUNT_KEY);
  const count = (stored[POPUP_VIEW_COUNT_KEY] || 0) + 1;
  await chrome.storage.local.set({ [POPUP_VIEW_COUNT_KEY]: count });
  if (count > SPOTLIGHT_MAX_VIEWS) return;

  openFullBtn.classList.add("spotlight");
  const callout = document.createElement("div");
  callout.className = "onboarding-callout";
  callout.innerHTML = `
    <span>💡 Tip: open in a full tab for a bigger, easier view.</span>
    <button type="button" class="onboarding-dismiss">Got it</button>
  `;
  document.querySelector(".app-header").appendChild(callout);
  callout.querySelector(".onboarding-dismiss").addEventListener("click", () => {
    callout.remove();
    openFullBtn.classList.remove("spotlight");
  });
}

let categoriesEditMode = false;
const categoryVisibleCounts = {};

// Older history entries stored a single "fileType" string; current ones
// store a "categories" array (a file can belong to more than one).
function entryCategories(h) {
  return h.categories || (h.fileType ? [h.fileType] : []);
}

function defaultHistoryFilters() {
  return { search: "", sort: "newest", status: "all", categories: [], categoryMode: "any", folder: "", dateFrom: "", dateTo: "" };
}

let historyFilters = defaultHistoryFilters();
let lastHistory = []; // most recent full (unfiltered) history — filter changes re-render from this instead of re-fetching

async function render() {
  await renderDriveStatus();
  const [history, saved] = await Promise.all([HistoryStore.getHistory(), BucketStore.getBuckets()]);
  lastHistory = history;
  renderCategories(history, saved);
  renderStats(history);
  renderHistoryFilters(saved);
  renderFilteredList();
}

// Everything a filter/sort control needs is already in memory (lastHistory),
// so re-applying filters never re-fetches from storage — keeps typing in the
// search box and toggling pills instant.
function renderFilteredList() {
  const filtered = applyHistoryFilters(lastHistory);
  renderList(filtered);
  const summary = document.getElementById("historyFilterSummary");
  if (summary) {
    summary.textContent = filtered.length === lastHistory.length
      ? `Showing all ${lastHistory.length} entries.`
      : `Showing ${filtered.length} of ${lastHistory.length} entries.`;
  }
}

function applyHistoryFilters(history) {
  const f = historyFilters;
  const result = history.filter((h) => {
    if (f.search) {
      const haystack = [h.filename, h.sheetName, h.tabName, h.folderName, ...entryCategories(h)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(f.search.toLowerCase())) return false;
    }

    if (f.status !== "all") {
      const bucket = h.status === "skipped" ? "skipped" : ((h.anomalyCount || 0) > 0 ? "flagged" : "routed");
      if (bucket !== f.status) return false;
    }

    if (f.folder && h.folderName !== f.folder) return false;

    if (f.dateFrom && h.timestamp < new Date(`${f.dateFrom}T00:00:00`).getTime()) return false;
    if (f.dateTo && h.timestamp > new Date(`${f.dateTo}T23:59:59`).getTime()) return false;

    if (f.categories.length) {
      const cats = entryCategories(h).map((c) => c.toLowerCase());
      const selected = f.categories.map((c) => c.toLowerCase());
      if (f.categoryMode === "exact") {
        // Exact set match: same size, every selected category present — not
        // just an overlap, and not a file tagged with extra categories too.
        if (cats.length !== selected.length || !selected.every((c) => cats.includes(c))) return false;
      } else if (!selected.some((c) => cats.includes(c))) {
        return false;
      }
    }

    return true;
  });

  result.sort((a, b) => {
    switch (f.sort) {
      case "oldest": return a.timestamp - b.timestamp;
      case "name-asc": return a.filename.localeCompare(b.filename);
      case "name-desc": return b.filename.localeCompare(a.filename);
      case "newest":
      default: return b.timestamp - a.timestamp;
    }
  });

  return result;
}

const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "routed", label: "Clean" },
  { value: "flagged", label: "Flagged" },
  { value: "skipped", label: "Skipped" }
];

function renderHistoryFilters(saved) {
  const el = document.getElementById("historyFilterBar");
  el.className = "filter-bar";

  const folders = [...new Set(lastHistory.map((h) => h.folderName).filter(Boolean))].sort();

  el.innerHTML = `
    <div class="filter-row">
      <input type="text" id="historySearchInput" placeholder="🔍 Search filename, sheet, folder..." value="${historyFilters.search}" />
      <select id="historySortSelect">
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
        <option value="name-asc">Name A→Z</option>
        <option value="name-desc">Name Z→A</option>
      </select>
      <select id="historyFolderSelect">
        <option value="">All folders</option>
        ${folders.map((f) => `<option value="${f}">${f}</option>`).join("")}
      </select>
      <button class="btn-ghost" id="clearHistoryFiltersBtn" type="button">Clear filters</button>
    </div>
    <div class="filter-row">
      <span class="subsection-label">Status</span>
      <div class="filter-pills" id="statusFilterPills">
        ${STATUS_FILTER_OPTIONS.map((o) => `<button type="button" class="filter-pill${historyFilters.status === o.value ? " active" : ""}" data-status="${o.value}">${o.label}</button>`).join("")}
      </div>
    </div>
    <div class="filter-row" style="align-items:flex-start">
      <span class="subsection-label">Categories</span>
      <div class="filter-pills" id="categoryFilterPills">
        ${saved.length
          ? saved.map((b) => `<button type="button" class="filter-pill${historyFilters.categories.includes(b.name) ? " active" : ""}" data-category="${b.name}">${b.name}</button>`).join("")
          : `<span style="color:var(--muted); font-size:12px">No categories saved yet.</span>`}
      </div>
      <div class="category-match-toggle" id="categoryMatchToggle">
        <button type="button" class="${historyFilters.categoryMode === "any" ? "active" : ""}" data-mode="any">Match any</button>
        <button type="button" class="${historyFilters.categoryMode === "exact" ? "active" : ""}" data-mode="exact">Exact match</button>
      </div>
    </div>
    <div class="filter-row">
      <span class="subsection-label">Date range</span>
      <input type="date" id="historyDateFrom" value="${historyFilters.dateFrom}" />
      <span style="color:var(--muted); font-size:12px">to</span>
      <input type="date" id="historyDateTo" value="${historyFilters.dateTo}" />
    </div>
    <p id="historyFilterSummary" class="setup-hint" style="margin:0"></p>
  `;

  el.querySelector("#historySortSelect").value = historyFilters.sort;
  el.querySelector("#historyFolderSelect").value = historyFilters.folder;

  el.querySelector("#historySearchInput").addEventListener("input", (e) => {
    historyFilters.search = e.target.value;
    renderFilteredList();
  });

  el.querySelector("#historySortSelect").addEventListener("change", (e) => {
    historyFilters.sort = e.target.value;
    renderFilteredList();
  });

  el.querySelector("#historyFolderSelect").addEventListener("change", (e) => {
    historyFilters.folder = e.target.value;
    renderFilteredList();
  });

  el.querySelectorAll("[data-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      historyFilters.status = btn.dataset.status;
      renderHistoryFilters(saved);
      renderFilteredList();
    });
  });

  el.querySelectorAll("[data-category]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.dataset.category;
      historyFilters.categories = historyFilters.categories.includes(name)
        ? historyFilters.categories.filter((n) => n !== name)
        : [...historyFilters.categories, name];
      renderHistoryFilters(saved);
      renderFilteredList();
    });
  });

  el.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      historyFilters.categoryMode = btn.dataset.mode;
      renderHistoryFilters(saved);
      renderFilteredList();
    });
  });

  el.querySelector("#historyDateFrom").addEventListener("change", (e) => {
    historyFilters.dateFrom = e.target.value;
    renderFilteredList();
  });
  el.querySelector("#historyDateTo").addEventListener("change", (e) => {
    historyFilters.dateTo = e.target.value;
    renderFilteredList();
  });

  el.querySelector("#clearHistoryFiltersBtn").addEventListener("click", () => {
    historyFilters = defaultHistoryFilters();
    renderHistoryFilters(saved);
    renderFilteredList();
  });
}

async function renderDriveStatus() {
  const statusEl = document.getElementById("driveStatus");
  const connectBtn = document.getElementById("connectDriveBtn");
  const disconnectBtn = document.getElementById("disconnectDriveBtn");
  try {
    const connected = await GoogleApi.isConnected();
    if (connected) {
      statusEl.textContent = "Connected ✓";
      connectBtn.style.display = "none";
      disconnectBtn.style.display = "";
    } else {
      statusEl.textContent = "Not connected yet.";
      connectBtn.style.display = "";
      disconnectBtn.style.display = "none";
    }
  } catch (e) {
    // Never let a Drive-status failure block the rest of the dashboard from rendering.
    console.error("GSheet Router: could not check Drive connection", e);
    statusEl.textContent = "Could not check connection status.";
    connectBtn.style.display = "";
    disconnectBtn.style.display = "none";
  }
}

const connectDriveBtn = document.getElementById("connectDriveBtn");
connectDriveBtn.addEventListener("click", DomUtils.guardClick(connectDriveBtn, async () => {
  // Interactive sign-in opens a new window, which auto-closes the toolbar
  // action popup (and kills this script) the moment it loses focus — only
  // safe to run this from the full tab.
  if (isPopup) {
    chrome.runtime.openOptionsPage();
    window.close();
    return;
  }
  const statusEl = document.getElementById("driveStatus");
  statusEl.textContent = "Connecting...";
  try {
    await GoogleApi.getAuthToken({ interactive: true });
    await renderDriveStatus();
  } catch (e) {
    console.error("GSheet Router: Drive connect failed", e);
    statusEl.textContent = "Could not connect: " + e.message;
  }
}));

const disconnectDriveBtn = document.getElementById("disconnectDriveBtn");
disconnectDriveBtn.addEventListener("click", DomUtils.guardClick(disconnectDriveBtn, async () => {
  await GoogleApi.disconnect();
  await renderDriveStatus();
}));

function renderCategories(history, saved) {
  renderBucketSummary(saved);

  const container = document.getElementById("bucketInputs");
  const actions = document.getElementById("categoryActions");
  container.innerHTML = "";

  if (categoriesEditMode) {
    container.className = "bucket-inputs";
    const rowCount = Math.max(5, saved.length);
    for (let i = 0; i < rowCount; i++) {
      addBucketRow(container, saved[i], i >= 5);
    }
    actions.innerHTML = `
      <button class="btn-secondary" id="addBucketBtn" type="button">+ Add another category</button>
      <button class="btn-primary" id="saveBucketsBtn" type="button">Save categories</button>
      <span id="bucketStatus" class="bucket-status"></span>
    `;
    document.getElementById("addBucketBtn").addEventListener("click", () => addBucketRow(container, null, true));
    const saveBucketsBtn = document.getElementById("saveBucketsBtn");
    saveBucketsBtn.addEventListener("click", DomUtils.guardClick(saveBucketsBtn, saveBuckets));
  } else {
    container.className = "bucket-inputs view-mode";
    saved.forEach((b) => {
      const matches = history.filter((h) => entryCategories(h).includes(b.name));
      const flagged = matches.filter((h) => (h.anomalyCount || 0) > 0).length;
      const row = document.createElement("div");
      row.className = "bucket-view-row";
      row.innerHTML = `
        <div class="bucket-view-main">
          <span class="bucket-view-name">${b.name}</span>
          <span class="bucket-view-count">${matches.length} routed${flagged ? `, ${flagged} flagged` : ""}</span>
        </div>
        <p class="bucket-view-desc">${b.description}</p>
        <p class="bucket-view-hint">View files →</p>
      `;
      // File lists open in a full-width modal instead of expanding inline —
      // squeezed into a ~220px grid card, filenames/dates/links had no room
      // and nothing was scrollable, so a long list just kept growing the card.
      row.addEventListener("click", () => openCategoryFilesModal(b, matches));
      container.appendChild(row);
    });
    actions.innerHTML = `
      <button class="btn-secondary" id="editBucketsBtn" type="button">Edit categories</button>
      <button class="btn-secondary" id="addCategoryFromViewBtn" type="button">+ Add category</button>
    `;
    document.getElementById("editBucketsBtn").addEventListener("click", () => {
      categoriesEditMode = true;
      render();
    });
    document.getElementById("addCategoryFromViewBtn").addEventListener("click", showAddCategoryForm);
  }
}

function renderCategoryFiles(container, categoryName, matches) {
  const sorted = [...matches].sort((a, b) => b.timestamp - a.timestamp);
  const visibleCount = categoryVisibleCounts[categoryName] || 10;
  const visible = sorted.slice(0, visibleCount);

  container.innerHTML = visible.length
    ? visible
        .map(
          (h) => `
        <div class="category-file-row">
          <span class="category-file-name" title="${h.filename}">${h.filename}</span>
          <span class="category-file-time">${new Date(h.timestamp).toLocaleDateString()}</span>
          ${h.link ? `<a href="${h.link}" target="_blank" class="mini-open-link">Open</a>` : ""}
          ${h.link ? `<button type="button" class="btn-ghost copy-link-btn" data-link="${h.link}">Copy link</button>` : ""}
        </div>
      `
        )
        .join("")
    : `<p class="setup-hint" style="margin:6px 0 0">No files routed yet.</p>`;

  if (sorted.length > visibleCount) {
    const showMoreBtn = document.createElement("button");
    showMoreBtn.type = "button";
    showMoreBtn.className = "btn-ghost show-more-btn";
    showMoreBtn.textContent = `Show more (${sorted.length - visibleCount} more)`;
    showMoreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      categoryVisibleCounts[categoryName] = visibleCount + 10;
      // Re-render just this list in place — calling the full-page render()
      // here would also tear down the modal this list lives in.
      renderCategoryFiles(container, categoryName, matches);
    });
    container.appendChild(showMoreBtn);
  }

  container.querySelectorAll(".mini-open-link").forEach((link) => {
    link.addEventListener("click", (e) => e.stopPropagation());
  });

  container.querySelectorAll(".copy-link-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(btn.dataset.link);
        const original = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = original;
        }, 1200);
      } catch (err) {
        btn.textContent = "Copy failed";
      }
    });
  });
}

function closeCategoryFilesModal() {
  const existing = document.getElementById("categoryFilesModal");
  if (existing) existing.remove();
  document.removeEventListener("keydown", handleModalEscapeKey);
}

function handleModalEscapeKey(e) {
  if (e.key === "Escape") closeCategoryFilesModal();
}

// Full-width overlay for a category's file list — gives filenames, dates,
// and the Open/Copy link actions real room, and scrolls internally instead
// of stretching a ~220px grid card taller and taller.
function openCategoryFilesModal(bucket, matches) {
  closeCategoryFilesModal(); // only one open at a time

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.id = "categoryFilesModal";
  overlay.innerHTML = `
    <div class="modal-card">
      <div class="modal-header">
        <div>
          <h2>${bucket.name}</h2>
          <p>${bucket.description}</p>
        </div>
        <button type="button" class="modal-close-btn" id="modalCloseBtn">✕</button>
      </div>
      <div class="modal-body" id="modalBody"></div>
    </div>
  `;

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeCategoryFilesModal();
  });
  overlay.querySelector("#modalCloseBtn").addEventListener("click", closeCategoryFilesModal);
  document.addEventListener("keydown", handleModalEscapeKey);

  document.body.appendChild(overlay);
  renderCategoryFiles(overlay.querySelector("#modalBody"), bucket.name, matches);
}

function showAddCategoryForm() {
  if (document.getElementById("addCategoryForm")) return; // already open

  const actions = document.getElementById("categoryActions");
  const form = document.createElement("div");
  form.id = "addCategoryForm";
  form.className = "bucket-row add-category-form";
  form.innerHTML = `
    <p class="mini-form-title">New category</p>
    <input type="text" id="newCategoryName" placeholder="Category name" />
    <textarea id="newCategoryDescription" placeholder="What makes a file belong here?" rows="2"></textarea>
    <div id="addCategoryStatus" class="bucket-status"></div>
    <div class="setup-actions">
      <button class="btn-primary" id="confirmAddCategoryBtn" type="button">Add category</button>
      <button class="btn-ghost" id="cancelAddCategoryBtn" type="button">Cancel</button>
    </div>
  `;
  actions.parentElement.insertBefore(form, actions);

  document.getElementById("cancelAddCategoryBtn").addEventListener("click", () => form.remove());
  const confirmAddCategoryBtn = document.getElementById("confirmAddCategoryBtn");
  confirmAddCategoryBtn.addEventListener("click", DomUtils.guardClick(confirmAddCategoryBtn, () => submitNewCategory(form, false)));
}

async function submitNewCategory(form, forceAdd) {
  const status = document.getElementById("addCategoryStatus");
  const name = document.getElementById("newCategoryName").value.trim();
  const description = document.getElementById("newCategoryDescription").value.trim();

  if (!name || !description) {
    status.textContent = "Both a name and a description are required.";
    status.className = "bucket-status err";
    return;
  }

  const saved = await BucketStore.getBuckets();

  if (!forceAdd) {
    const exactMatch = saved.find((b) => b.name.trim().toLowerCase() === name.toLowerCase());
    if (exactMatch) {
      status.innerHTML = `⚠ You already have a category named "${exactMatch.name}".`;
      status.className = "bucket-status err";
      return;
    }

    status.textContent = "Checking...";
    status.className = "bucket-status";
    const check = await AiClassify.checkCategory({ name, description, existingCategories: saved });
    if (!check.valid || check.duplicateOf) {
      status.innerHTML = `⚠ ${check.reason || "This looks like it overlaps with an existing category."} `;
      status.className = "bucket-status err";
      const forceBtn = document.createElement("button");
      forceBtn.type = "button";
      forceBtn.className = "btn-ghost";
      forceBtn.textContent = "Add anyway";
      forceBtn.addEventListener("click", DomUtils.guardClick(forceBtn, () => submitNewCategory(form, true)));
      status.appendChild(forceBtn);
      return;
    }
  }

  saved.push({ name, description });
  await BucketStore.setBuckets(saved);
  form.remove();
  render();
}

function renderBucketSummary(saved) {
  const summary = document.getElementById("bucketSummary");
  const names = saved.filter((b) => b && b.name && b.name.trim()).map((b) => b.name.trim());
  summary.textContent = names.length ? `Currently saved: ${names.join(", ")}` : "No categories saved yet.";
}

function addBucketRow(container, existing, removable) {
  const row = document.createElement("div");
  row.className = "bucket-row";
  row.innerHTML = `
    <input type="text" class="bucket-name" placeholder="Category name (e.g. PnL Extract)" />
    <textarea class="bucket-description" placeholder="What makes a file belong here? (e.g. Monthly profit &amp; loss exports with revenue/expense line items)" rows="2"></textarea>
    ${removable ? '<button type="button" class="btn-ghost danger remove-bucket">Remove</button>' : ""}
  `;
  row.querySelector(".bucket-name").value = (existing && existing.name) || "";
  row.querySelector(".bucket-description").value = (existing && existing.description) || "";
  if (removable) {
    row.querySelector(".remove-bucket").addEventListener("click", () => row.remove());
  }
  container.appendChild(row);
}

async function saveBuckets() {
  const status = document.getElementById("bucketStatus");
  try {
    const container = document.getElementById("bucketInputs");
    const values = Array.from(container.querySelectorAll(".bucket-row"))
      .map((row) => ({
        name: row.querySelector(".bucket-name").value.trim(),
        description: row.querySelector(".bucket-description").value.trim()
      }))
      .filter((b) => b.name || b.description); // drop unused extra rows

    if (!BucketStore.isComplete(values)) {
      status.textContent = "You need at least 5 categories, each with a name and a description.";
      status.className = "bucket-status err";
      return;
    }

    const namesSeen = new Set();
    const dupe = values.find((b) => {
      const key = b.name.toLowerCase();
      if (namesSeen.has(key)) return true;
      namesSeen.add(key);
      return false;
    });
    if (dupe) {
      status.textContent = `"${dupe.name}" is listed more than once — category names must be unique.`;
      status.className = "bucket-status err";
      return;
    }

    await BucketStore.setBuckets(values);
    status.textContent = "Saved.";
    status.className = "bucket-status ok";
    categoriesEditMode = false;
    render();
  } catch (e) {
    status.textContent = "Could not save: " + e.message;
    status.className = "bucket-status err";
  }
}

function renderStats(history) {
  const stats = document.getElementById("stats");
  const routed = history.filter((h) => h.status === "routed").length;
  const flagged = history.filter((h) => (h.anomalyCount || 0) > 0).length;
  const skipped = history.filter((h) => h.status === "skipped").length;

  stats.innerHTML = `
    ${statCard(routed, "Files routed")}
    ${statCard(flagged, "Flagged for review")}
    ${statCard(skipped, "Skipped")}
  `;
}

function statCard(value, label) {
  return `<div class="stat-card"><div class="value">${value}</div><div class="label">${label}</div></div>`;
}

function renderList(history) {
  const list = document.getElementById("list");

  if (lastHistory.length === 0) {
    list.innerHTML = `<div class="empty">No uploads yet — download a CSV or XLSX to see it here.</div>`;
    return;
  }
  if (history.length === 0) {
    list.innerHTML = `<div class="empty">No entries match your filters.</div>`;
    return;
  }

  list.innerHTML = history
    .map((h) => {
      const badgeClass = h.status === "skipped" ? "skipped" : (h.anomalyCount > 0 ? "flagged" : "routed");
      const badgeText = h.status === "skipped" ? "Skipped" : (h.anomalyCount > 0 ? `${h.anomalyCount} flagged` : "Clean");
      const time = new Date(h.timestamp).toLocaleString();
      const linkHtml = h.link ? `<a href="${h.link}" target="_blank">Open</a>` : "";
      const categoryHtml = entryCategories(h).map((cat) => `<span class="row-tag">${cat}</span>`).join("");
      const folderHtml = h.folderName ? `<span class="row-folder">📁 ${h.folderName}</span>` : "";

      return `
        <div class="row">
          <div class="row-main">
            <span class="filename" title="${h.filename}">${h.filename}</span>
            <span class="badge ${badgeClass}">${badgeText}</span>
            <span class="time">${time}</span>
            ${linkHtml}
          </div>
          <div class="row-meta">
            ${categoryHtml}
            <span class="sheetname">${h.sheetName ? `→ ${h.sheetName}` : "—"}</span>
            ${folderHtml}
          </div>
        </div>
      `;
    })
    .join("");
}

const clearBtn = document.getElementById("clearBtn");
clearBtn.addEventListener("click", DomUtils.guardClick(clearBtn, async () => {
  if (confirm("Clear all upload history? This cannot be undone.")) {
    await HistoryStore.clearHistory();
    render();
  }
}));

render();
