// lib/domUtils.js — small shared UI helper used by both popup.js and options.js.

/** Wrap an async click handler so the element disables itself (and shows a
 *  loading state) for the duration of the call, blocking double-clicks. */
function guardClick(el, handler) {
  return async (...args) => {
    if (el.classList.contains("is-loading")) return;
    el.classList.add("is-loading");
    if ("disabled" in el) el.disabled = true;
    try {
      await handler(...args);
    } finally {
      el.classList.remove("is-loading");
      if ("disabled" in el) el.disabled = false;
    }
  };
}

window.DomUtils = { guardClick };
