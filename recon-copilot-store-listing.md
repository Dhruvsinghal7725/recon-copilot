# GSheet Router — Chrome Web Store listing kit

Copy-paste ready content for the Chrome Web Store Developer Dashboard
(chrome.google.com/webstore/devconsole). Fields are labeled to match what
you'll see in the dashboard.

---

## Store listing tab

### Extension name
```
GSheet Router
```

### Summary (max 132 characters)
```
Routes downloaded CSVs/XLSX straight into the right Google Sheet, with AI file-type detection and recon anomaly flags.
```
(117 characters)

### Category
```
Productivity
```

### Language
```
English (United States)
```

### Detailed description

```
GSheet Router cuts out the manual copy-paste between your downloads folder
and Google Sheets — and adds a layer of AI-assisted review most upload
tools skip entirely.

HOW IT WORKS
When you download a CSV or XLSX file, GSheet Router detects it
automatically and opens a small window asking where it should go:

- Search your existing Google Sheets and pick one
- Create a brand new sheet on the spot
- Skip it if you don't need to route this file

Before anything is written, GSheet Router sends a sample of the file to
Claude (Anthropic's AI) to:

- Identify what kind of file it is (PnL extract, vendor reconciliation,
  bank statement, GST report, or other)
- Suggest which tab it belongs in
- Flag likely issues before they reach your sheet — blank or zero totals,
  duplicate rows, missing dates, and debit/credit mismatches

You review the summary and any flags, confirm, and the data is appended
to the sheet and tab you chose.

WHO IT'S FOR
Built for finance, controllership, and operations analysts who regularly
pull CSV/XLSX exports from banks, ERPs, or vendor portals and consolidate
them in Google Sheets for reconciliation and reporting.

DASHBOARD
A built-in dashboard (right-click the extension icon → Options) shows
your recent uploads, which ones were flagged, and quick links back to the
sheets they were routed to.

WHAT IT DOES NOT DO
- It does not read or modify files it wasn't shown (only files you
  actively route through the popup)
- It does not access sheets other than the ones you search for or create
  through the extension
- It does not run in the background collecting data — it only activates
  when a matching file download completes

PERMISSIONS, IN PLAIN LANGUAGE
- Downloads: to notice when a new CSV/XLSX file finishes downloading
- Identity: to sign you into your own Google account for Drive/Sheets
  access (standard Google OAuth — GSheet Router never sees your password)
- Storage: to remember your upload history for the dashboard, on your
  device only
- Notifications: to alert you when a file is ready to route
```

---

## Privacy practices tab

Chrome's Privacy Practices tab asks you to justify each permission
individually. Use these:

### Single purpose description
```
GSheet Router detects downloaded spreadsheet files (CSV/XLSX) and helps
the user route their contents into a Google Sheet of their choosing,
with an AI-generated summary and data-quality check before the data is
written.
```

### Permission justifications

**downloads**
```
Used to detect when the user has finished downloading a .csv or .xlsx
file, which is the trigger for the extension's core routing feature. The
extension only reads download metadata (filename, source URL, MIME type)
— it does not modify or block downloads.
```

**identity**
```
Used to obtain an OAuth token via Chrome's built-in identity flow so the
user can sign in to their own Google account and grant access to Drive
and Sheets. No credentials are handled or stored by the extension itself.
```

**storage**
```
Used to store the user's upload history locally (chrome.storage.local)
so it can be displayed on the extension's dashboard (Options page). This
data never leaves the user's device.
```

**notifications**
```
Used to alert the user when a matching file has been detected and is
ready to be routed, since the routing window can otherwise open behind
other windows.
```

**Host permission: https://www.googleapis.com/***
```
Used to call the Google Drive API (search/create spreadsheets) and
Google Sheets API (read tab names, append rows) on behalf of the signed-
in user, scoped to files the user explicitly selects or creates through
the extension (drive.file scope — not full Drive access).
```

**Host permission: https://api.anthropic.com/***
```
Used to send a small sample of the detected file's headers and rows to
Anthropic's Claude API for file-type classification and data-quality
checks (e.g., duplicate rows, missing totals) before the user confirms
the data should be written to their sheet.
```

### Are you using remote code?
```
No — all extension logic ships inside the package. The host permissions
above are for API calls (Google APIs, Anthropic API), not remote script
loading.
```

### Data usage disclosure
Chrome will ask you to check boxes for what data you collect. Based on
this build, check:
- **Website content** (the spreadsheet rows/headers sent to Anthropic for
  classification)
- Leave personally identifiable information, financial/health info, etc.
  unchecked *unless* your actual finance files contain PII — if they do
  (e.g., vendor bank account numbers), check those boxes too and say so
  plainly in your privacy policy.

You'll also need to affirm:
```
I do not sell or transfer user data to third parties outside of approved
use cases, and I do not use user data for purposes unrelated to the
extension's single purpose.
```
(True as built — data only goes to Google's own APIs, under the user's
own OAuth grant, and to Anthropic for classification.)

---

## Privacy policy (host this on a public URL — GitHub Pages works)

Chrome requires a privacy policy URL for any listing requesting
Drive/Sheets scopes. Save this as `privacy-policy.md`, publish it (e.g.
GitHub Pages, Notion public page), and paste that URL into the dashboard.

```markdown
# GSheet Router — Privacy Policy

Last updated: [DATE]

## What this extension does
GSheet Router detects CSV/XLSX files you download and, at your request,
routes their contents into a Google Sheet you select or create. Before
writing to the sheet, it sends a sample of the file to Anthropic's Claude
API to classify the file type and flag likely data issues.

## What data is accessed
- **Downloaded file metadata** (filename, source URL, file type) — read
  via Chrome's Downloads API, used only to detect matching files.
- **File contents** (headers and rows of the CSV/XLSX you choose to
  route) — read locally in your browser, then:
  - Written to the Google Sheet you select, via your own authenticated
    Google session
  - Sent to Anthropic's Claude API for classification and anomaly
    detection
- **Upload history** (filename, destination sheet, timestamp, flag
  count) — stored locally on your device via chrome.storage.local. This
  never leaves your device and is not visible to us or anyone else.

## What we do not do
- We do not operate a server that stores your files or data
- We do not sell, rent, or share your data with advertisers
- We do not access Google Drive files other than the ones you search for
  or create through the extension (drive.file scope)
- We do not read files you have not explicitly routed through the
  extension's popup

## Third parties involved
- **Google** (Drive API, Sheets API) — under your own OAuth grant, per
  Google's privacy policy: https://policies.google.com/privacy
- **Anthropic** (Claude API) — receives only the sample rows/headers of
  files you actively route, for classification purposes, per Anthropic's
  privacy policy: https://www.anthropic.com/legal/privacy

## Data retention
Upload history is stored only in your local browser storage and persists
until you clear it via the dashboard's "Clear history" button or
uninstall the extension.

## Contact
[YOUR EMAIL]
```

---

## Screenshots checklist (need 1–5, 1280x800 or 640x400)

Capture these for the strongest listing:
1. The popup mid-flow, showing the AI summary + an anomaly flag (your
   most differentiated feature — lead with it)
2. The sheet-search step, showing a real (or demo) list of matches
3. The dashboard/options page with a few history rows
4. The auto-popup notification moment, if you can screenshot it
   triggering right after a download

## Promo tile (optional, 440x280)
Simple version: extension icon + "GSheet Router" + one line: "AI-checked
uploads to Google Sheets."
