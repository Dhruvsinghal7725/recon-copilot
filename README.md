# GSheet Router

An extension that catches CSV/XLSX downloads (and already-saved Google
Sheets you open) and helps route them into the right Google Sheet — AI
suggests the category, checks for anomalies, and logs everything to a
searchable dashboard.

No backend. Auth, Drive/Sheets calls, and the AI call all happen straight
from the extension, calling a Bifrost (OpenAI-compatible) gateway for
classification.

---

## Installing it (for judges / anyone trying it out)

Chrome extensions aren't installed from a link the way a web app is —
here's the two-minute manual version:

1. Download this repo: **Code → Download ZIP** (top of the GitHub page),
   then unzip it.
2. Go to `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the unzipped `recon-copilot` folder
   (the one containing `manifest.json`).
5. That's it — the extension is active. Try either flow:
   - **Download a CSV/XLSX** — a small routing window pops up automatically.
   - **Open an already-saved Google Sheet** — after a moment, a toast in
     the corner offers to tag it into a category.
6. First time you connect, Chrome will show a normal Google sign-in/consent
   screen — that's you authorizing **your own** Google account (Drive +
   Sheets access), not connecting to anyone else's data.

If your Chrome is centrally managed (e.g. a corporate laptop) and
"Developer mode" or "Load unpacked" is greyed out or blocked by policy,
that's an IT policy restriction, not a bug — try a personal machine/profile
instead.

---

## 0. What you need before starting

- A Google account (personal or work — work accounts may need Drive API
  allowed by your Google Workspace admin)
- A Google Cloud project (free tier is enough)
- An OpenAI-compatible API key/endpoint (this build points at a Bifrost
  gateway — swap the constants in `lib/aiClassify.js` for your own)
- Chrome (or any Chromium browser — Edge, Brave work too)

---

## 1. Google Cloud setup (OAuth for Drive + Sheets)

1. Go to https://console.cloud.google.com and create a new project (or
   reuse one).
2. **APIs & Services → Library** → enable:
   - Google Drive API
   - Google Sheets API
3. **APIs & Services → OAuth consent screen**:
   - User type: External (Internal if you're on Google Workspace and only
     need it for yourself/your org)
   - Fill in app name ("GSheet Router"), your email, done
   - Scopes: add `drive.file` and `spreadsheets` (the same two used in
     `manifest.json`)
   - Under **Test users**, add your own Google account email. This keeps
     the app in "Testing" mode, which skips Google's full verification
     process — fine for personal/hackathon use, but only test users can
     sign in until you either stay in testing or submit for verification.
4. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Chrome Extension**
   - Item ID: the extension's ID (see below — it's fixed, not path-dependent)
5. Copy the generated Client ID and paste it into `manifest.json`:
   ```json
   "oauth2": {
     "client_id": "PASTE_IT_HERE.apps.googleusercontent.com",
     ...
   }
   ```
6. Reload the extension in `chrome://extensions` after editing the manifest.

**Why the Extension ID is fixed, not path-dependent:** normally, an
unpacked extension's ID is derived from its folder path on disk — so the
*same code* unzipped to a different path (a teammate's laptop, a judge's
machine) gets a *different* ID, and the OAuth client (registered against
one specific ID) rejects it. `manifest.json` pins a `"key"` (the base64
public half of a keypair) so the ID is always the same
(`femgaidflnkokfaikablfplonmienojg`) no matter who loads it or from where.
The matching private key is kept outside this repo — it isn't needed to
run the extension, only to ever produce a signed `.crx` later.

---

## 2. AI classification key

`lib/aiClassify.js` currently points at a Bifrost (OpenAI-compatible)
gateway with a hardcoded key — fine for a demo/hackathon build, but it
ships inside the extension for anyone who inspects it. Swap in your own
`OPENAI_API_KEY` / `OPENAI_ENDPOINT` there before any real/production use,
and see step 5 below for the production-safe (server-side) alternative.

---

## 3. Load it locally and test

1. Go to `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. **Load unpacked** → select the `recon-copilot` folder
4. Pin the extension (optional — the popup opens automatically on
   download anyway)
5. Download any `.csv` or `.xlsx` file — a small window should pop up
   automatically
6. First time you pick "search" or "create", Chrome will show the Google
   sign-in / consent screen. Approve it.
7. Try the full flow: search for an existing sheet or create a new one →
   review the AI summary and any flagged anomalies → confirm

**If the auto-refetch of the source URL fails** (common for internal
tools with session-based download links), the popup will show a
drag-and-drop zone instead — just drag the file you downloaded into it.

**Check the dashboard:** right-click the extension icon → **Options**, or
go to `chrome://extensions`, click "Details" on GSheet Router, then
"Extension options."

---

## 4. Debugging tips

- **Service worker logs**: `chrome://extensions` → GSheet Router →
  "service worker" link → opens DevTools for `background.js`
- **Popup logs**: right-click inside the open popup → Inspect
- **"Error 400: redirect_uri_mismatch" or similar OAuth errors**: almost
  always means the Extension ID in the Google Cloud OAuth client doesn't
  match your currently-loaded extension's ID — recheck `chrome://extensions`
- **Sheets API 403**: usually means the OAuth consent screen scopes don't
  match what's requested in `manifest.json`, or your Google account isn't
  in the test users list yet

---

## 5. Deploying

You have two realistic options depending on what "deploy" means for your
hackathon:

### Option A — Demo-ready, not published (fastest, recommended for today)

Just keep it as "Load unpacked" on your laptop. This is genuinely how most
hackathon projects get judged live — nothing extra to do. Zip the folder
as a backup:

```bash
cd recon-copilot
zip -r ../recon-copilot.zip . -x "*.DS_Store"
```

### Option B — Publish to the Chrome Web Store (for real personal/team use)

1. **Move the API key server-side first.** Publishing with a hardcoded
   key in `lib/aiClassify.js` means it ships inside the public .crx —
   anyone can extract it. Minimum viable fix: deploy a single serverless
   function (Cloudflare Worker, Vercel Edge Function, or a tiny Cloud
   Function) that holds the key and forwards the classification request.
   Change the `fetch` URL in `aiClassify.js` to point at your function
   instead of the gateway directly, and drop the `Authorization` header
   (the function adds it server-side).
2. Register as a Chrome Web Store developer (one-time $5 fee):
   https://chrome.google.com/webstore/devconsole
3. Zip the extension folder (see command above).
4. In the Developer Dashboard: **New item** → upload the zip.
5. Fill in the store listing: description, screenshots (1280x800 or
   640x400), icon (you already have `icons/icon128.png`), category.
6. **Privacy practices tab**: you'll need to justify the `drive.file`,
   `spreadsheets`, `downloads`, and `identity` permissions in plain
   language (what each is used for) — Google reviews this manually for
   anything touching Drive/Sheets scopes.
7. Since Drive/Sheets scopes are "sensitive," publishing **publicly**
   triggers Google's OAuth verification process (can take days to weeks,
   sometimes needs a demo video). If this is just for you or your team:
   - Keep the Chrome Web Store listing **Private** (restricted to your
     Google Workspace org, or "Unlisted" with the link shared only with
     teammates)
   - Keep the OAuth consent screen in **Testing** mode with your team's
     emails added as test users — this avoids the verification process
     entirely for internal use
8. Submit for review. Unlisted/private + testing-mode OAuth reviews are
   typically much faster than a public listing with sensitive scopes.

---

## 6. About the "webapp" part

The dashboard (`options.html`) only reads `chrome.storage.local`, which is
local to one browser profile — there's no separate hosted webapp here by
design, since that would need a backend + database just to sync data
across devices, which isn't worth the hackathon time.

If you later want a *real* shared dashboard (e.g., your whole finance team
sees everyone's uploads), the natural upgrade path is:
- Swap `chrome.storage.local` writes for calls to a small hosted API
  (Firebase/Supabase are fastest to stand up) that also does the
  Drive/Sheets writes server-side
- Host a separate React dashboard (Vercel/Netlify) reading from the same
  backend
- That's a good "phase 2 / production roadmap" slide for your pitch, even
  if you don't build it today
