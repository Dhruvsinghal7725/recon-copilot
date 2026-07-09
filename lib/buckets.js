// lib/buckets.js — the user's 5 custom file categories, stored locally.
// Each bucket has a name and a description of what qualifies a file for it.
// Names can repeat across buckets — the description is what actually drives
// classification, since it's sent to the AI as reasoning context.

const BUCKETS_KEY = "buckets";

async function getBuckets() {
  const data = await chrome.storage.local.get(BUCKETS_KEY);
  return data[BUCKETS_KEY] || [];
}

async function setBuckets(buckets) {
  await chrome.storage.local.set({ [BUCKETS_KEY]: buckets });
}

function isComplete(buckets) {
  return (
    Array.isArray(buckets) &&
    buckets.length >= 5 &&
    buckets.every((b) => b && b.name && b.name.trim() && b.description && b.description.trim())
  );
}

window.BucketStore = { getBuckets, setBuckets, isComplete };
