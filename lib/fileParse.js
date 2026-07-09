// lib/fileParse.js — turns raw bytes into { headers, rows } regardless of
// whether they came from a re-fetched URL or a dropped file.

function parseCsvText(text) {
  const result = Papa.parse(text.trim(), { skipEmptyLines: true });
  const [headers, ...rows] = result.data;
  return { headers: headers || [], rows: rows || [] };
}

function getXlsxSheetNames(buffer) {
  return XLSX.read(buffer, { type: "array" }).SheetNames;
}

function parseXlsxArrayBuffer(buffer, sheetName) {
  const workbook = XLSX.read(buffer, { type: "array" });
  const targetName = sheetName || workbook.SheetNames[0];
  const sheet = workbook.Sheets[targetName];
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
  const [headers, ...rows] = data;
  return { headers: headers || [], rows: rows || [] };
}

/** Try to re-download the file from its original source URL (approach A). */
async function tryFetchSource(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch (e) {
    return null; // CORS, expired signed URL, auth wall, etc. — expected sometimes
  }
}

function pathToFileUrl(path) {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  return "file:///" + normalized;
}

/** Try to read the just-downloaded file straight off disk (needs "Allow access to file URLs"). */
async function tryFetchLocalFile(fullPath) {
  if (!fullPath) return null;
  try {
    const res = await fetch(pathToFileUrl(fullPath));
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch (e) {
    return null; // file:// access not enabled for this extension yet — expected sometimes
  }
}

/** Read a File object (from drag-drop or <input type=file>) as an ArrayBuffer. */
function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

/** Dispatch to the right parser based on file extension. */
function parseByExtension(extension, arrayBuffer, sheetName) {
  if (extension === "csv") {
    const text = new TextDecoder("utf-8").decode(arrayBuffer);
    return parseCsvText(text);
  }
  return parseXlsxArrayBuffer(arrayBuffer, sheetName);
}

window.FileParse = {
  parseCsvText,
  parseXlsxArrayBuffer,
  getXlsxSheetNames,
  tryFetchSource,
  tryFetchLocalFile,
  readFileAsArrayBuffer,
  parseByExtension
};
