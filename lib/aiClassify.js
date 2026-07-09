// lib/aiClassify.js — calls the Bifrost gateway (OpenAI-compatible) directly
// from the extension.
//
// IMPORTANT (say this out loud in your demo): hardcoding an API key in an
// unpacked/dev extension is fine for a hackathon, but it ships the key to
// anyone who inspects the extension. For real rollout, swap this fetch for
// a call to a small backend (even a single Cloud Function) that holds the
// key server-side and forwards the request.

const OPENAI_API_KEY = "sk-bf-cb23dbbc-6442-4d02-87a0-56d9040889e5";
const OPENAI_ENDPOINT = "https://gateway-buildathon.ltl.sh/v1/chat/completions";
const OPENAI_MODEL = "gpt-4o"; // swap to "gpt-5.5" if you want the stronger model

// `sheets` (an array of { name, headers, sampleRows }) is passed instead of
// headers/sampleRows when checking a multi-sheet Excel batch — every sheet's
// (small, capped) sample rides in this ONE call rather than firing one call
// per sheet, so cost stays flat regardless of how many sheets are batched.
async function classifyFile({ filename, headers, sampleRows, sheets, categories }) {
  const prompt = sheets && sheets.length
    ? buildMultiSheetPrompt({ filename, sheets, categories })
    : buildPrompt({ filename, headers, sampleRows, categories });

  const res = await fetch(OPENAI_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      max_tokens: 700,
      temperature: 0,
      messages: [{ role: "user", content: prompt }]
    })
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`AI classify failed (${res.status}): ${text}`);
  }

  const data = await res.json();
  const text = data.choices?.[0]?.message?.content || "";
  return parseModelJson(text);
}

function buildPrompt({ filename, headers, sampleRows, categories }) {
  const rowsPreview = sampleRows.map((r) => r.join(" | ")).join("\n");

  return `You are helping a finance controllership analyst figure out which category a downloaded file belongs in, before it gets routed to a Google Sheet.

Filename: ${filename}
Column headers: ${headers.join(", ")}
Sample rows (pipe-separated):
${rowsPreview}

The user has defined these file categories, each with their own reasoning for what belongs in it (names may repeat — go by the reasoning, not just the name):
${categoryListText(categories)}

Pick up to 3 of these categories whose reasoning best matches this file, ranked most-likely first, each with its own confidence. If your top match has confidence below 0.6, also propose up to 2 brand-new category suggestions (name + one-sentence description) that would fit this file better than any existing one.

Respond with ONLY a JSON object, no prose, no markdown fences, matching this shape:
{
  "candidates": [
    { "category": "one of the user's categories listed above, or \\"other\\"", "confidence": 0.0-1.0 }
  ],
  "newCategorySuggestions": [
    { "name": "short new category name", "description": "one sentence describing what belongs here", "confidence": 0.0-1.0 }
  ],
  "suggestedTabName": "a short tab name to use",
  "anomalies": [
    { "issue": "short description", "severity": "low | medium | high" }
  ],
  "summary": ["short bullet point describing what this file contains"]
}

Leave "newCategorySuggestions" empty if an existing category already fits well. Check specifically for: blank or zero totals where a total column exists, duplicate rows (same key columns repeated), missing dates or date gaps, and debit/credit or amount mismatches. Also judge whether this looks like genuine transactional data versus fake/placeholder/synthetic filler (e.g. lorem ipsum, obviously repeating dummy values, an unfilled template) — if it does not look genuine, add an anomaly with severity "high" whose issue starts with "Not genuine:" explaining why. If nothing is wrong, return an empty anomalies array. Keep "summary" as an array of short bullet points (a phrase, not a full sentence) — usually just one item, but split into more only when the file genuinely covers distinct topics worth calling out separately.`;
}

function categoryListText(categories) {
  return categories && categories.length
    ? categories.map((c) => `"${c.name}" — ${c.description}`).join("\n")
    : "(none defined — use \"other\")";
}

// Every sheet in a batch gets checked here — in this ONE prompt, each sheet's
// sample capped small by the caller — instead of only checking the first
// sheet or spending a separate AI call per sheet.
function buildMultiSheetPrompt({ filename, sheets, categories }) {
  const sheetsPreview = sheets
    .map((s) => {
      const rowsPreview = s.sampleRows.map((r) => r.join(" | ")).join("\n");
      return `Sheet "${s.name}"\nColumns: ${s.headers.join(", ")}\nSample rows (pipe-separated):\n${rowsPreview}`;
    })
    .join("\n\n");

  return `You are helping a finance controllership analyst figure out which category a downloaded multi-sheet Excel workbook belongs in, before every sheet in it gets routed into a Google Sheet together as one batch.

Filename: ${filename}
This workbook has ${sheets.length} sheets being routed together. Sample rows from each (capped to limit cost):

${sheetsPreview}

The user has defined these file categories, each with their own reasoning for what belongs in it (names may repeat — go by the reasoning, not just the name):
${categoryListText(categories)}

Pick up to 3 of these categories whose reasoning best matches this WORKBOOK AS A WHOLE (weighing every sheet together, not just the first), ranked most-likely first, each with its own confidence. If your top match has confidence below 0.6, also propose up to 2 brand-new category suggestions (name + one-sentence description) that would fit this workbook better than any existing one.

Respond with ONLY a JSON object, no prose, no markdown fences, matching this shape:
{
  "candidates": [
    { "category": "one of the user's categories listed above, or \\"other\\"", "confidence": 0.0-1.0 }
  ],
  "newCategorySuggestions": [
    { "name": "short new category name", "description": "one sentence describing what belongs here", "confidence": 0.0-1.0 }
  ],
  "suggestedTabName": "a short tab name to use",
  "anomalies": [
    { "sheet": "which sheet name this issue was found in", "issue": "short description", "severity": "low | medium | high" }
  ],
  "summary": ["Sheet \"Name\" — short description of what it contains"]
}

Leave "newCategorySuggestions" empty if an existing category already fits well. For EACH sheet, check specifically for: blank or zero totals where a total column exists, duplicate rows (same key columns repeated), missing dates or date gaps, and debit/credit or amount mismatches — tag every anomaly you report with the "sheet" it came from. Also judge whether each sheet looks like genuine transactional data versus fake/placeholder/synthetic filler — if any sheet does not look genuine, add an anomaly for that sheet with severity "high" whose issue starts with "Not genuine:" explaining why. If nothing is wrong across any sheet, return an empty anomalies array. "summary" must have exactly one bullet per sheet, in the form 'Sheet "Name" — short description', covering every sheet listed above in the same order.`;
}

function parseModelJson(text) {
  const cleaned = text.trim().replace(/^```json\s*|```$/g, "");
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    return {
      candidates: [{ category: "other", confidence: 0 }],
      newCategorySuggestions: [],
      suggestedTabName: "Sheet1",
      anomalies: [],
      summary: ["Could not parse AI response — routed without classification."],
      _raw: text
    };
  }
}

/** Sanity-check a user-authored category before it's saved — flags both
 *  nonsense entries and ones that just restate an existing category. */
async function checkCategory({ name, description, existingCategories }) {
  const existingList = existingCategories && existingCategories.length
    ? existingCategories.map((c) => `"${c.name}" — ${c.description}`).join("\n")
    : "(none saved yet)";

  const prompt = `You are validating a new file-classification category a user wants to add to their recon tool.

New category name: ${name}
New category description: ${description}

Existing categories already saved:
${existingList}

Judge two things:
1. Is this a genuine, sensible category for sorting real business/finance files — not spam, gibberish, or a joke entry?
2. Does it mean essentially the same thing as one of the existing categories above, even if worded differently (e.g. "Issue" vs "Issues", "System Failure" vs "System Failures")?

Respond with ONLY a JSON object, no prose, no markdown fences:
{ "valid": true or false, "reason": "one short sentence, especially if invalid or a near-duplicate", "duplicateOf": "the exact name of the overlapping existing category, or null" }`;

  try {
    const res = await fetch(OPENAI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        max_tokens: 150,
        temperature: 0,
        messages: [{ role: "user", content: prompt }]
      })
    });
    if (!res.ok) return { valid: true, reason: "", duplicateOf: null };
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || "";
    const cleaned = text.trim().replace(/^```json\s*|```$/g, "");
    const parsed = JSON.parse(cleaned);
    return { valid: parsed.valid !== false, reason: parsed.reason || "", duplicateOf: parsed.duplicateOf || null };
  } catch (e) {
    return { valid: true, reason: "", duplicateOf: null }; // don't block additions if the check itself fails
  }
}

/** A fresh category idea based purely on this file's own content, for
 *  pre-filling the manual "+ New category" form when the main classification
 *  pass didn't already propose one (e.g. an existing category fit well). */
async function suggestCategoryFromFile({ filename, headers, sampleRows }) {
  const rowsPreview = sampleRows.slice(0, 20).map((r) => r.join(" | ")).join("\n");
  const prompt = `Based on this file's content, suggest ONE short category name and a one-sentence description of what belongs in it — regardless of any category the file might already be classified as.

Filename: ${filename}
Column headers: ${headers.join(", ")}
Sample rows (pipe-separated):
${rowsPreview}

Respond with ONLY a JSON object, no prose, no markdown fences:
{ "name": "short category name", "description": "one sentence describing what belongs here" }`;

  try {
    const res = await fetch(OPENAI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        max_tokens: 150,
        temperature: 0,
        messages: [{ role: "user", content: prompt }]
      })
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || "";
    const cleaned = text.trim().replace(/^```json\s*|```$/g, "");
    const parsed = JSON.parse(cleaned);
    return parsed.name && parsed.description ? parsed : null;
  } catch (e) {
    return null; // fall back to a blank form if this fails
  }
}

window.AiClassify = { classifyFile, checkCategory, suggestCategoryFromFile };
