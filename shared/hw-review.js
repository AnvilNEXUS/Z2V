/*!
 * SOVRAEG Homework Review Engine (hw-review.js)
 * Version: 4.0.0
 * Dependencies: None (Pure Vanilla JS)
 *
 * Provides:
 * - Self-contained URL hash review links (#review=...) using native CompressionStream (deflate-raw) + Base64URL
 * - Optional hosted JSON pointer (?reviewUrl=...)
 * - Local .state.json and PKZIP (Method 0 / STORE) .zip bundle reader (including audio/media Blobs)
 * - Scoped, bilingual-ready Review Mode Banner & file picker
 */
(() => {
  'use strict';

  if (window.SovraegReview && window.SovraegReview.__initialized) return;

  const REVIEW_SCHEMA = "sovraeg-review-v1";
  const VERSION = "4.0.0";

  let activeOptions = null;
  let isReviewMode = false;
  let currentReviewData = null;
  let fileInputEl = null;

  /* --------------------------------------------------------------------------
     1. BASE64URL & DEFLAT-RAW COMPRESSION CODEC
     -------------------------------------------------------------------------- */
  function bytesToBase64Url(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function base64UrlToBytes(b64url) {
    let b64 = String(b64url || "").replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  async function compressBytes(bytes) {
    if (typeof CompressionStream === "undefined") {
      return { compressed: false, bytes };
    }
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const outBuf = await new Response(cs.readable).arrayBuffer();
    return { compressed: true, bytes: new Uint8Array(outBuf) };
  }

  async function decompressBytes(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser does not support DecompressionStream for compressed review links.");
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const outBuf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(outBuf);
  }

  async function encodeState(stateObj) {
    const jsonStr = JSON.stringify(stateObj);
    const rawBytes = new TextEncoder().encode(jsonStr);
    try {
      const { compressed, bytes } = await compressBytes(rawBytes);
      const prefix = compressed ? "z." : "u.";
      return prefix + bytesToBase64Url(bytes);
    } catch (err) {
      return "u." + bytesToBase64Url(rawBytes);
    }
  }

  async function decodeState(token) {
    if (!token || typeof token !== "string") {
      throw new Error("Empty review token.");
    }
    const trimmed = token.trim();
    let mode = "z";
    let payload = trimmed;

    if (trimmed.startsWith("z.")) {
      mode = "z";
      payload = trimmed.slice(2);
    } else if (trimmed.startsWith("u.")) {
      mode = "u";
      payload = trimmed.slice(2);
    }

    const bytes = base64UrlToBytes(payload);
    const jsonBytes = mode === "z" ? await decompressBytes(bytes) : bytes;
    const jsonStr = new TextDecoder().decode(jsonBytes);
    const parsed = JSON.parse(jsonStr);

    if (!parsed || typeof parsed !== "object") {
      throw new Error("Invalid review payload format.");
    }
    return parsed;
  }

  async function buildReviewUrl(stateObj, explicitBaseUrl) {
    const token = await encodeState(stateObj);
    let baseUrl = explicitBaseUrl;
    if (!baseUrl) {
      if (window.location && /^https?:$/i.test(window.location.protocol)) {
        baseUrl = window.location.origin + window.location.pathname;
      } else {
        baseUrl = "";
      }
    }
    return baseUrl ? `${baseUrl}#review=${token}` : `#review=${token}`;
  }

  /* --------------------------------------------------------------------------
     2. PURE VANILLA JS PKZIP (METHOD 0 / STORE) READER
     -------------------------------------------------------------------------- */
  function guessMimeFromFilename(filename) {
    const ext = String(filename || "").split(".").pop().toLowerCase();
    const map = {
      m4a: "audio/mp4",
      mp4: "audio/mp4",
      webm: "audio/webm",
      ogg: "audio/ogg",
      mp3: "audio/mpeg",
      wav: "audio/wav",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      json: "application/json",
      md: "text/markdown"
    };
    return map[ext] || "application/octet-stream";
  }

  function parseZipStoreEntries(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    const len = bytes.length;
    if (len < 22) throw new Error("ZIP file is too small or corrupted.");

    // Locate End of Central Directory (0x06054b50) scanning backward
    let eocdOffset = -1;
    const minOffset = Math.max(0, len - 65557);
    for (let i = len - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error("Invalid ZIP file: End of Central Directory not found.");
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder("utf-8");
    const entries = [];

    let ptr = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
      if (ptr + 46 > len || view.getUint32(ptr, true) !== 0x02014b50) {
        throw new Error("Invalid ZIP file: Central Directory header mismatch.");
      }
      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const uncompSize = view.getUint32(ptr + 24, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const fullPath = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      if (fullPath.endsWith("/")) continue; // directory entry
      if (method !== 0) continue; // Only Method 0 (STORE) is unpacked without external libs

      if (localHeaderOffset + 30 > len || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        continue;
      }
      const lNameLen = view.getUint16(localHeaderOffset + 26, true);
      const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      const dataEnd = dataStart + (compSize || uncompSize);
      if (dataEnd > len) continue;

      const fileBytes = bytes.slice(dataStart, dataEnd);
      const baseName = fullPath.split("/").pop();
      entries.push({ path: fullPath, name: baseName, data: fileBytes });
    }

    return entries;
  }

  async function readReviewFile(file) {
    if (!file) throw new Error("No file selected.");
    const nameLower = (file.name || "").toLowerCase();

    if (nameLower.endsWith(".json")) {
      const text = await file.text();
      const stateObj = JSON.parse(text);
      return { stateObj, audioBlobs: {}, source: "json-file" };
    }

    if (nameLower.endsWith(".zip")) {
      const buf = await file.arrayBuffer();
      const entries = parseZipStoreEntries(buf);
      const stateEntry = entries.find(e =>
        e.name.toLowerCase().endsWith(".state.json") || e.name.toLowerCase() === "state.json"
      );
      if (!stateEntry) {
        throw new Error("No .state.json file was found inside this ZIP archive.");
      }
      const stateText = new TextDecoder("utf-8").decode(stateEntry.data);
      const stateObj = JSON.parse(stateText);

      const audioBlobs = {};
      entries.forEach(e => {
        if (e === stateEntry) return;
        const mime = guessMimeFromFilename(e.name);
        if (mime.startsWith("audio/") || mime.startsWith("image/")) {
          audioBlobs[e.name] = new Blob([e.data], { type: mime });
        }
      });

      return { stateObj, audioBlobs, source: "zip-file" };
    }

    throw new Error("Unsupported file type. Please select a .state.json or .zip submission file.");
  }

  /* --------------------------------------------------------------------------
     3. SCOPED REVIEW BANNER UI
     -------------------------------------------------------------------------- */
  function injectStyles() {
    if (document.getElementById("hw-review-styles")) return;
    const style = document.createElement("style");
    style.id = "hw-review-styles";
    style.textContent = `
      .hw-review-banner {
        max-width: 820px;
        margin: 14px auto 0;
        padding: 14px 18px;
        border-radius: 14px;
        border: 2px solid #2d6e41;
        background: #edf6ef;
        color: #1c2b21;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.08);
        display: flex;
        flex-direction: column;
        gap: 10px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      }
      [data-theme="dark"] .hw-review-banner {
        background: #1a2820;
        border-color: #4aa868;
        color: #eef7f0;
      }
      .hw-review-banner-top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .hw-review-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 9999px;
        background: #2d6e41;
        color: #ffffff;
        font-size: 0.76rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .hw-review-meta {
        font-size: 0.9rem;
        line-height: 1.45;
      }
      .hw-review-warning {
        padding: 8px 12px;
        border-radius: 8px;
        background: #fdf4dc;
        border: 1px solid #d89635;
        color: #4a3108;
        font-size: 0.84rem;
        font-weight: 600;
      }
      [data-theme="dark"] .hw-review-warning {
        background: rgba(216, 150, 53, 0.2);
        color: #f5deb3;
      }
      .hw-review-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .hw-review-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 38px;
        padding: 0 14px;
        border-radius: 10px;
        border: 1px solid #2d6e41;
        background: #ffffff;
        color: #1c2b21;
        font-size: 0.85rem;
        font-weight: 700;
        cursor: pointer;
      }
      .hw-review-btn:hover {
        background: #dfeee3;
      }
      [data-theme="dark"] .hw-review-btn {
        background: #233329;
        border-color: #4aa868;
        color: #eef7f0;
      }
      .hw-review-btn-primary {
        background: #2d6e41;
        color: #ffffff;
      }
      .hw-review-btn-primary:hover {
        background: #225632;
      }
    `;
    document.head.appendChild(style);
  }

  function removeBanner() {
    const existing = document.getElementById("hw-review-banner");
    if (existing) existing.remove();
  }

  function renderBanner(stateObj, meta) {
    injectStyles();
    removeBanner();

    const bilingual = Boolean(activeOptions && activeOptions.bilingual);
    const student = stateObj.studentName || "Student";
    const dateStr = stateObj.submittedAt ? String(stateObj.submittedAt).slice(0, 10) : "";
    const scoreStr = stateObj.objectiveScore ? ` • Score: ${stateObj.objectiveScore}` : "";
    const hasAudioBlobs = meta && meta.audioCount > 0;
    const expectedAudio = stateObj.audioMeta ? Object.keys(stateObj.audioMeta).length : 0;

    const banner = document.createElement("aside");
    banner.id = "hw-review-banner";
    banner.className = "hw-review-banner";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Review Mode");

    const titleText = bilingual
      ? "Review Mode / Chế độ xem lại bài làm"
      : "Review Mode";

    let audioNote = "";
    if (expectedAudio > 0 && !hasAudioBlobs) {
      audioNote = bilingual
        ? "Note: This review link shows all answers and mistakes. To listen to the student's audio recordings, click 'Attach .ZIP / .JSON' and select the submission .zip file. / Lưu ý: Liên kết này hiển thị toàn bộ câu trả lời và lỗi sai. Để nghe bản ghi âm, hãy chọn tệp .zip bài nộp."
        : "Note: This review link shows all answers and mistakes. To listen to audio recordings, click 'Attach .ZIP / .JSON' and select the submission .zip file.";
    }

    let mismatchNote = "";
    if (
      activeOptions &&
      activeOptions.activityTitle &&
      stateObj.activityTitle &&
      stateObj.activityTitle !== activeOptions.activityTitle
    ) {
      mismatchNote = bilingual
        ? `Warning: This review file was created for "${stateObj.activityTitle}", not "${activeOptions.activityTitle}". / Cảnh báo: Tệp xem lại này thuộc hoạt động khác.`
        : `Warning: This review file was created for "${stateObj.activityTitle}", not "${activeOptions.activityTitle}".`;
    }

    banner.innerHTML = `
      <div class="hw-review-banner-top">
        <span class="hw-review-pill">🔎 ${titleText}</span>
        <span style="font-size:0.82rem;font-weight:600;opacity:0.85;">${dateStr}</span>
      </div>
      <div class="hw-review-meta">
        <strong>${escapeHtml(student)}</strong>${escapeHtml(scoreStr)}
        ${hasAudioBlobs ? ` • 🎙 ${meta.audioCount} audio file(s) loaded` : ""}
      </div>
      ${mismatchNote ? `<div class="hw-review-warning">${escapeHtml(mismatchNote)}</div>` : ""}
      ${audioNote ? `<div class="hw-review-warning">${escapeHtml(audioNote)}</div>` : ""}
      <div class="hw-review-actions">
        <button type="button" id="hw-review-attach-btn" class="hw-review-btn">
          📂 ${bilingual ? "Attach .ZIP / .JSON / Tải tệp xem lại" : "Attach .ZIP / .JSON"}
        </button>
        <button type="button" id="hw-review-exit-btn" class="hw-review-btn hw-review-btn-primary">
          ↺ ${bilingual ? "Start Fresh Attempt / Làm bài mới" : "Start Fresh Attempt"}
        </button>
      </div>
    `;

    const mountTarget = (activeOptions && activeOptions.mountBannerBefore)
      ? document.querySelector(activeOptions.mountBannerBefore)
      : document.querySelector("main");

    if (mountTarget && mountTarget.parentNode) {
      mountTarget.parentNode.insertBefore(banner, mountTarget);
    } else {
      document.body.insertBefore(banner, document.body.firstChild);
    }

    document.getElementById("hw-review-attach-btn").addEventListener("click", () => openFilePicker());
    document.getElementById("hw-review-exit-btn").addEventListener("click", () => exitReview());
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* --------------------------------------------------------------------------
     4. LIFECYCLE: LOAD, HYDRATE, FILE PICKER & EXIT
     -------------------------------------------------------------------------- */
  function ensureFileInput() {
    if (fileInputEl) return fileInputEl;
    fileInputEl = document.createElement("input");
    fileInputEl.type = "file";
    fileInputEl.accept = ".json,.zip,application/json,application/zip";
    fileInputEl.style.display = "none";
    fileInputEl.id = "hw-review-file-input";
    document.body.appendChild(fileInputEl);

    fileInputEl.addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      fileInputEl.value = "";
      if (!file) return;
      try {
        const { stateObj, audioBlobs, source } = await readReviewFile(file);
        applyReview(stateObj, audioBlobs, source);
      } catch (err) {
        alert(`Could not load review file: ${err && err.message ? err.message : "Invalid file."}`);
      }
    });
    return fileInputEl;
  }

  function openFilePicker() {
    const input = ensureFileInput();
    input.click();
  }

  function applyReview(stateObj, audioBlobs, source) {
    isReviewMode = true;
    currentReviewData = stateObj;
    const meta = {
      source,
      audioCount: audioBlobs ? Object.keys(audioBlobs).length : 0
    };
    renderBanner(stateObj, meta);
    if (activeOptions && typeof activeOptions.onHydrate === "function") {
      activeOptions.onHydrate(stateObj, audioBlobs || {}, meta);
    }
  }

  function exitReview() {
    isReviewMode = false;
    currentReviewData = null;
    removeBanner();
    if (window.location.hash && window.location.hash.includes("review=")) {
      try {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch (e) {
        window.location.hash = "";
      }
    }
    if (activeOptions && typeof activeOptions.onExitReview === "function") {
      activeOptions.onExitReview();
    } else {
      window.location.reload();
    }
  }

  async function checkUrlForReview() {
    // 1. Check URL Hash: #review=...
    const hash = window.location.hash || "";
    const hashMatch = hash.match(/[#&]review=([^&]+)/);
    if (hashMatch && hashMatch[1]) {
      try {
        const stateObj = await decodeState(decodeURIComponent(hashMatch[1]));
        applyReview(stateObj, {}, "url-hash");
        return true;
      } catch (err) {
        console.error("Failed to decode #review link:", err);
        alert("This review link appears to be incomplete or corrupted.");
        return false;
      }
    }

    // 2. Check Query Parameter: ?reviewUrl=...
    const params = new URLSearchParams(window.location.search || "");
    const reviewUrl = params.get("reviewUrl");
    if (reviewUrl) {
      try {
        const res = await fetch(reviewUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const stateObj = await res.json();
        applyReview(stateObj, {}, "remote-url");
        return true;
      } catch (err) {
        console.error("Failed to fetch reviewUrl:", err);
        alert("Could not automatically load the remote review file (CORS or network error). Please use 'Attach .ZIP / .JSON' instead.");
        return false;
      }
    }

    return false;
  }

  function init(options) {
    activeOptions = options || {};
    ensureFileInput();
    window.addEventListener("hashchange", () => {
      if (window.location.hash && window.location.hash.includes("review=")) {
        checkUrlForReview();
      }
    });
    return checkUrlForReview();
  }

  window.SovraegReview = {
    __initialized: true,
    VERSION,
    SCHEMA: REVIEW_SCHEMA,
    init,
    encodeState,
    decodeState,
    buildReviewUrl,
    readReviewFile,
    openFilePicker,
    exitReview,
    isReviewMode: () => isReviewMode,
    getCurrentReview: () => currentReviewData
  };
})();