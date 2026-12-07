/*!
 * SOVRAEG Homework Review Rails (shared/hw-review.js)
 * Version: 4.0.3 | Schema: sovraeg-review-v1
 * Pure vanilla JavaScript — zero external dependencies.
 *
 * Companion to shared/hw-submit.js (which remains unmodified).
 * Enables:
 *  - Zero-download #review=... compressed URL hash links (deflate-raw + Base64URL)
 *  - Optional ?reviewUrl=... remote JSON/ZIP fetching (CORS-enabled hosts)
 *  - Local .state.json and .zip (Method 0 STORE & Method 8 DEFLATE) attachment/drop
 *  - Read-only Review Mode banner, activity mismatch guard, and Teacher Note Mode
 *  - Optional Teacher "THIS HOMEWORK ONLINE" hyperlink (concealed unless valid http/https URL)
 */
(function (global) {
  "use strict";

  if (global.SovraegReview && global.SovraegReview.VERSION === "4.0.3") {
    return;
  }

  const VERSION = "4.0.3";
  const SCHEMA = "sovraeg-review-v1";
  const STYLE_ID = "hw-review-injected-styles";
  const BANNER_ID = "hw-review-banner";
  const MODAL_ID = "hw-review-loader-modal";
  const TEACHER_MODAL_ID = "hw-review-teacher-modal";

  // Defensive safety bounds against malformed / bomb payloads
  const MAX_DECOMPRESSED_JSON_BYTES = 2 * 1024 * 1024;   // 2 MB JSON state cap
  const MAX_ZIP_ENTRIES = 200;
  const MAX_ZIP_TOTAL_BYTES = 100 * 1024 * 1024;         // 100 MB extracted media cap

  const internal = {
    adapter: null,
    active: false,
    teacherAuthorized: false,
    teacherMode: false,
    currentState: null,
    currentArtifacts: new Map(), // filename -> { blob, url, mimeType, archivePath }
    currentSource: null,         // "hash" | "url" | "file-json" | "file-zip"
    objectUrls: [],
    bilingual: true,
    teacherSyncHandler: null,
    hashListenerBound: false
  };

  /* ------------------------------------------------------------------------
     1. TEXT, URL SANITIZATION & BILINGUAL HELPERS
     ------------------------------------------------------------------------ */
  function t(en, vi) {
    return internal.bilingual ? `${en} / ${vi}` : en;
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeHttpUrl(raw) {
    const trimmed = String(raw == null ? "" : raw).trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.href;
      }
      return "";
    } catch (e) {
      return "";
    }
  }

  function isSafeKey(key) {
    return key !== "__proto__" && key !== "constructor" && key !== "prototype";
  }

  function sanitizeStringMap(obj) {
    const clean = {};
    if (!obj || typeof obj !== "object") return clean;
    Object.keys(obj).forEach(k => {
      if (!isSafeKey(k)) return;
      if (typeof obj[k] === "string") {
        const trimmed = obj[k].trim();
        if (trimmed.length > 0) clean[k] = trimmed;
      }
    });
    return clean;
  }

  function revokeTrackedUrls() {
    while (internal.objectUrls.length > 0) {
      const u = internal.objectUrls.pop();
      try { URL.revokeObjectURL(u); } catch (e) { }
    }
  }

  function trackObjectUrl(blob) {
    const url = URL.createObjectURL(blob);
    internal.objectUrls.push(url);
    return url;
  }

  function guessMimeFromFilename(filename) {
    const ext = String(filename || "").split(".").pop().toLowerCase();
    const map = {
      m4a: "audio/mp4",
      mp4: "audio/mp4",
      webm: "audio/webm",
      mp3: "audio/mpeg",
      ogg: "audio/ogg",
      wav: "audio/wav",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
      pdf: "application/pdf",
      json: "application/json",
      md: "text/markdown",
      zip: "application/zip"
    };
    return map[ext] || "application/octet-stream";
  }

  function isSafeArchivePath(p) {
    if (!p || typeof p !== "string") return false;
    if (p.startsWith("/") || p.startsWith("\\") || p.includes("\\")) return false;
    const parts = p.split("/");
    return !parts.some(seg => seg === ".." || seg === ".");
  }

  /* ------------------------------------------------------------------------
     2. BASE64URL & NATIVE DEFLATE-RAW COMPRESSION
     ------------------------------------------------------------------------ */
  function bytesToBase64Url(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      const slice = bytes.subarray(i, i + chunk);
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  function base64UrlToBytes(b64url) {
    const normalized = String(b64url || "")
      .trim()
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + "=".repeat(padLen);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  async function compressDeflateRaw(uint8) {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    writer.write(uint8);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function decompressDeflateRaw(uint8, maxOutputBytes) {
    const cap = typeof maxOutputBytes === "number" && maxOutputBytes > 0
      ? maxOutputBytes
      : MAX_ZIP_TOTAL_BYTES;
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(uint8);
    writer.close();

    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        total += value.byteLength;
        if (total > cap) {
          try { await reader.cancel(); } catch (e) { }
          throw new Error("Decompressed review payload exceeds maximum safe size.");
        }
        chunks.push(value);
      }
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return out;
  }

  function buildCompactStateForEncoding(reviewStateObj) {
    const normalized = validateReviewStateShape(reviewStateObj);
    const clone = Object.assign({}, normalized);
    const fb = normalized.teacherFeedback || { summary: "", onlineUrl: "", byQuestion: {} };
    const cleanFb = {
      summary: String(fb.summary || "").trim(),
      byQuestion: sanitizeStringMap(fb.byQuestion)
    };
    const validOnlineUrl = sanitizeHttpUrl(fb.onlineUrl);
    if (validOnlineUrl) {
      cleanFb.onlineUrl = validOnlineUrl;
    }
    clone.teacherFeedback = cleanFb;
    return clone;
  }

  async function encodeState(reviewStateObj) {
    const payloadObj = buildCompactStateForEncoding(reviewStateObj);
    const jsonStr = JSON.stringify(payloadObj);
    const rawBytes = new TextEncoder().encode(jsonStr);
    if (typeof CompressionStream === "function") {
      try {
        const compressed = await compressDeflateRaw(rawBytes);
        return {
          token: "z1." + bytesToBase64Url(compressed),
          usedCompression: true,
          rawBytes: rawBytes.length,
          encodedBytes: compressed.length
        };
      } catch (e) {
        // Fall through to uncompressed j1 format
      }
    }
    return {
      token: "j1." + bytesToBase64Url(rawBytes),
      usedCompression: false,
      rawBytes: rawBytes.length,
      encodedBytes: rawBytes.length
    };
  }

  async function decodeState(token) {
    const clean = String(token || "").trim();
    if (!clean) throw new Error("Empty review token.");

    let jsonBytes;
    if (clean.startsWith("z1.")) {
      if (typeof DecompressionStream !== "function") {
        throw new Error("This browser cannot decompress z1 review links. Please attach the .state.json or .zip file instead.");
      }
      const compressed = base64UrlToBytes(clean.slice(3));
      jsonBytes = await decompressDeflateRaw(compressed, MAX_DECOMPRESSED_JSON_BYTES);
    } else if (clean.startsWith("j1.")) {
      jsonBytes = base64UrlToBytes(clean.slice(3));
      if (jsonBytes.byteLength > MAX_DECOMPRESSED_JSON_BYTES) {
        throw new Error("Review payload exceeds maximum safe size.");
      }
    } else {
      // Backwards-tolerant attempt: try deflate-raw then raw JSON
      const raw = base64UrlToBytes(clean);
      try {
        jsonBytes = typeof DecompressionStream === "function"
          ? await decompressDeflateRaw(raw, MAX_DECOMPRESSED_JSON_BYTES)
          : raw;
      } catch (e) {
        jsonBytes = raw;
      }
      if (jsonBytes.byteLength > MAX_DECOMPRESSED_JSON_BYTES) {
        throw new Error("Review payload exceeds maximum safe size.");
      }
    }

    const parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
    validateReviewStateShape(parsed);
    return parsed;
  }

  function validateReviewStateShape(obj) {
    if (!obj || typeof obj !== "object") {
      throw new Error("Review data is not a valid JSON object.");
    }
    if (!obj.answers || typeof obj.answers !== "object") {
      throw new Error("Review file is missing required 'answers' data.");
    }
    if (!obj.schema) {
      obj.schema = SCHEMA;
    }
    if (!obj.teacherFeedback || typeof obj.teacherFeedback !== "object") {
      obj.teacherFeedback = { summary: "", onlineUrl: "", byQuestion: {} };
    }
    obj.teacherFeedback.summary = typeof obj.teacherFeedback.summary === "string"
      ? obj.teacherFeedback.summary
      : "";
    obj.teacherFeedback.onlineUrl = sanitizeHttpUrl(obj.teacherFeedback.onlineUrl);
    obj.teacherFeedback.byQuestion = sanitizeStringMap(obj.teacherFeedback.byQuestion);
    return obj;
  }

  function resolveBaseActivityUrl(explicitBaseUrl) {
    if (explicitBaseUrl && /^https?:\/\//i.test(explicitBaseUrl)) {
      return explicitBaseUrl.split("#")[0].split("?")[0];
    }
    if (global.location && /^https?:$/i.test(global.location.protocol)) {
      return global.location.origin + global.location.pathname;
    }
    return "";
  }

  async function buildReviewUrl(reviewStateObj, options) {
    const opts = options || {};
    const encoded = await encodeState(reviewStateObj);
    const hash = "#review=" + encoded.token + (opts.teacherMode ? "&teacher=1" : "");
    const baseUrl = resolveBaseActivityUrl(opts.baseUrl || (internal.adapter && internal.adapter.canonicalUrl));
    const url = baseUrl ? baseUrl + hash : hash;
    const warning = url.length > 8000
      ? t(
          "Review link is long (>8,000 chars). Some messaging apps may truncate very long links; attach the .state.json or .zip file if needed.",
          "Liên kết xem lại khá dài (>8.000 ký tự). Một số ứng dụng nhắn tin có thể cắt bớt; hãy đính kèm tệp .state.json hoặc .zip nếu cần."
        )
      : "";
    return {
      url,
      baseUrl,
      hash,
      token: encoded.token,
      usedCompression: encoded.usedCompression,
      rawBytes: encoded.rawBytes,
      urlLength: url.length,
      warning
    };
  }

  function createStateBlob(reviewStateObj) {
    const normalized = validateReviewStateShape(reviewStateObj);
    const pretty = JSON.stringify(normalized, null, 2);
    return new Blob([pretty], { type: "application/json;charset=utf-8" });
  }

  /* ------------------------------------------------------------------------
     3. PURE VANILLA JS PKZIP READER (METHOD 0 STORE + METHOD 8 DEFLATE)
     ------------------------------------------------------------------------ */
  async function parseZipArrayBuffer(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    if (bytes.length < 22) {
      throw new Error("File is too small to be a valid ZIP archive.");
    }

    // Locate End of Central Directory (EOCD) signature 0x06054b50
    const minOffset = Math.max(0, bytes.length - 65557);
    let eocdOffset = -1;
    for (let i = bytes.length - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error("Invalid ZIP archive: End of Central Directory not found.");
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    if (totalEntries > MAX_ZIP_ENTRIES) {
      throw new Error(`Invalid ZIP archive: too many entries (${totalEntries} > ${MAX_ZIP_ENTRIES}).`);
    }
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    if (cdOffset + cdSize > eocdOffset) {
      throw new Error("Invalid ZIP archive: Central Directory out of bounds.");
    }

    const decoder = new TextDecoder("utf-8");
    const entries = [];
    let cursor = cdOffset;
    let totalExtractedBytes = 0;

    for (let i = 0; i < totalEntries; i++) {
      if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
        throw new Error("Invalid ZIP archive: malformed Central Directory header.");
      }
      const method = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const localHeaderOffset = view.getUint32(cursor + 42, true);

      const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
      const archivePath = decoder.decode(nameBytes);
      cursor += 46 + nameLen + extraLen + commentLen;

      // Skip directory placeholders and macOS __MACOSX resource forks
      if (!archivePath || archivePath.endsWith("/") || archivePath.startsWith("__MACOSX/")) {
        continue;
      }
      if (!isSafeArchivePath(archivePath)) {
        continue;
      }

      if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        throw new Error(`Invalid ZIP archive: local header missing for ${archivePath}`);
      }
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > bytes.length) {
        throw new Error(`Invalid ZIP archive: entry data truncated for ${archivePath}`);
      }

      const remainingBudget = MAX_ZIP_TOTAL_BYTES - totalExtractedBytes;
      if (remainingBudget <= 0) {
        throw new Error("ZIP archive exceeds maximum safe extracted size (100 MB).");
      }

      const rawSlice = bytes.subarray(dataStart, dataEnd);
      let fileBytes;
      if (method === 0) {
        if (rawSlice.byteLength > remainingBudget) {
          throw new Error("ZIP archive exceeds maximum safe extracted size (100 MB).");
        }
        fileBytes = rawSlice.slice();
      } else if (method === 8) {
        if (typeof DecompressionStream !== "function") {
          throw new Error("Cannot read compressed (DEFLATE) ZIP in this browser. Attach the .state.json file instead.");
        }
        fileBytes = await decompressDeflateRaw(rawSlice, remainingBudget);
      } else {
        continue;
      }

      totalExtractedBytes += fileBytes.byteLength;
      const basename = archivePath.split("/").pop();
      entries.push({ archivePath, basename, data: fileBytes });
    }

    return entries;
  }

  async function parseReviewFile(fileOrBlob) {
    if (!fileOrBlob) throw new Error("No file selected.");
    const name = String(fileOrBlob.name || "").toLowerCase();
    const buf = await fileOrBlob.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    const looksLikeZip =
      name.endsWith(".zip") ||
      (head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b);

    if (looksLikeZip) {
      const entries = await parseZipArrayBuffer(buf);
      const stateEntry =
        entries.find(e => e.basename.toLowerCase().endsWith(".state.json")) ||
        entries.find(e => e.basename.toLowerCase() === "review-state.json") ||
        entries.find(e => e.basename.toLowerCase().endsWith(".json"));

      if (!stateEntry) {
        throw new Error(
          t(
            "No review state (.state.json) file was found inside this ZIP. Older V3 submissions do not contain review state.",
            "Không tìm thấy tệp trạng thái (.state.json) trong gói ZIP này. Bài nộp phiên bản cũ (V3) không chứa dữ liệu xem lại."
          )
        );
      }

      const parsedState = validateReviewStateShape(
        JSON.parse(new TextDecoder("utf-8").decode(stateEntry.data))
      );

      revokeTrackedUrls();
      const artifacts = new Map();
      for (const entry of entries) {
        if (entry === stateEntry) continue;
        if (entry.basename.toLowerCase().endsWith(".md")) continue;
        const mimeType = guessMimeFromFilename(entry.basename);
        const blob = new Blob([entry.data], { type: mimeType });
        const url = trackObjectUrl(blob);
        const record = {
          filename: entry.basename,
          archivePath: entry.archivePath,
          blob,
          url,
          mimeType,
          sizeBytes: blob.size
        };
        artifacts.set(entry.basename, record);
        artifacts.set(entry.basename.toLowerCase(), record);
        artifacts.set(entry.archivePath, record);
      }

      return { source: "file-zip", state: parsedState, artifacts };
    }

    // Otherwise treat as .state.json
    if (buf.byteLength > MAX_DECOMPRESSED_JSON_BYTES) {
      throw new Error("Review JSON file exceeds maximum safe size.");
    }
    const text = new TextDecoder("utf-8").decode(new Uint8Array(buf));
    const parsedState = validateReviewStateShape(JSON.parse(text));
    revokeTrackedUrls();
    return { source: "file-json", state: parsedState, artifacts: new Map() };
  }

  /* ------------------------------------------------------------------------
     4. DETECT REVIEW PAYLOAD FROM URL HASH OR QUERY
     ------------------------------------------------------------------------ */
  function safeDecodeURIComponent(str) {
    try {
      return decodeURIComponent(str);
    } catch (e) {
      return str;
    }
  }

  function parseHashParams(hashStr) {
    const cleaned = String(hashStr || "").replace(/^#/, "");
    const params = {};
    if (!cleaned) return params;
    cleaned.split("&").forEach(pair => {
      if (!pair) return;
      const eq = pair.indexOf("=");
      if (eq === -1) {
        const k = safeDecodeURIComponent(pair);
        if (isSafeKey(k)) params[k] = "";
      } else {
        const k = safeDecodeURIComponent(pair.slice(0, eq));
        const v = safeDecodeURIComponent(pair.slice(eq + 1));
        if (isSafeKey(k)) params[k] = v;
      }
    });
    return params;
  }

  function isTeacherUrlActive() {
    if (!global.location) return false;
    const hashParams = parseHashParams(global.location.hash);
    const searchParams = new URLSearchParams(global.location.search || "");
    return hashParams.teacher === "1" || searchParams.get("teacher") === "1";
  }

  async function detectReviewFromLocation() {
    if (!global.location) return null;
    const hashParams = parseHashParams(global.location.hash);
    const searchParams = new URLSearchParams(global.location.search || "");
    const teacherRequested = isTeacherUrlActive();

    if (hashParams.review) {
      const state = await decodeState(hashParams.review);
      revokeTrackedUrls();
      return {
        source: "hash",
        state,
        artifacts: new Map(),
        teacherRequested
      };
    }

    const reviewUrl = sanitizeHttpUrl(searchParams.get("reviewUrl"));
    if (reviewUrl) {
      const resp = await fetch(reviewUrl, { credentials: "omit" });
      if (!resp.ok) {
        throw new Error(`Could not fetch review file (HTTP ${resp.status}).`);
      }
      const blob = await resp.blob();
      const pseudoFile = new Blob([blob], { type: blob.type });
      pseudoFile.name = reviewUrl.split("?")[0].split("/").pop() || "review.state.json";
      const parsed = await parseReviewFile(pseudoFile);
      parsed.source = "url";
      parsed.teacherRequested = teacherRequested;
      return parsed;
    }

    return null;
  }

  /* ------------------------------------------------------------------------
     5. INJECTED SCOPED CSS FOR REVIEW BANNER, LOADER MODAL & TEACHER EDITOR
     ------------------------------------------------------------------------ */
  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .hw-review-banner {
        position: relative;
        z-index: 45;
        max-width: 820px;
        margin: 14px auto 0;
        padding: 14px 16px;
        border-radius: var(--radius-lg, 14px);
        background: var(--vi-soft, #fcf5e3);
        border: 2px solid var(--vi-border, #e3ba65);
        color: var(--text-primary, #261b12);
        box-shadow: var(--shadow-md, 0 4px 14px rgba(0, 0, 0, 0.1));
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .hw-review-banner-top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .hw-review-badge-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .hw-review-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 10px;
        border-radius: 9999px;
        font-size: 0.78rem;
        font-weight: 700;
        background: var(--accent, #b8551b);
        color: #ffffff;
      }
      .hw-review-meta {
        font-size: 0.86rem;
        color: var(--text-secondary, #534031);
        line-height: 1.45;
      }
      .hw-review-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .hw-review-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 36px;
        padding: 6px 12px;
        border-radius: var(--radius-sm, 8px);
        border: 1px solid var(--border-strong, #c4ad8b);
        background: var(--bg-surface, #fffdf9);
        color: var(--text-primary, #261b12);
        font-size: 0.82rem;
        font-weight: 600;
        cursor: pointer;
        text-decoration: none;
      }
      .hw-review-btn:hover {
        background: var(--bg-subtle, #ede3d3);
      }
      .hw-review-btn-primary {
        background: var(--accent, #b8551b);
        border-color: var(--accent, #b8551b);
        color: #ffffff;
      }
      .hw-review-btn-primary:hover {
        background: var(--accent-hover, #9c4513);
      }
      .hw-review-btn-green {
        background: var(--green-accent, #2d6e41);
        border-color: var(--green-accent, #2d6e41);
        color: #ffffff;
      }
      .hw-review-btn-green:hover {
        background: var(--green-hover, #225632);
      }
      .hw-review-online-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .hw-review-online-btn {
        font-weight: 800;
        letter-spacing: 0.02em;
      }
      .hw-review-teacher-summary {
        padding: 10px 12px;
        border-radius: var(--radius-md, 10px);
        background: var(--bg-surface, #fffdf9);
        border-left: 4px solid var(--accent, #b8551b);
        font-size: 0.9rem;
        line-height: 1.5;
        white-space: pre-wrap;
      }
      .hw-review-notice {
        font-size: 0.82rem;
        padding: 8px 10px;
        border-radius: var(--radius-sm, 8px);
        background: var(--bg-surface, #fffdf9);
        border: 1px solid var(--border-color, #dfd0ba);
        color: var(--text-secondary, #534031);
      }
      .hw-review-notice.is-warn {
        background: var(--danger-soft, #fdf2f0);
        border-color: var(--danger-border, #efb6ae);
        color: var(--danger, #b83227);
        font-weight: 600;
      }
      .hw-review-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1300;
        background: rgba(24, 19, 15, 0.72);
        backdrop-filter: blur(4px);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .hw-review-modal-backdrop.is-open {
        display: flex;
      }
      .hw-review-modal-card {
        width: 100%;
        max-width: 540px;
        max-height: 90vh;
        overflow-y: auto;
        background: var(--bg-surface, #fffdf9);
        color: var(--text-primary, #261b12);
        border: 1px solid var(--border-color, #dfd0ba);
        border-radius: var(--radius-lg, 14px);
        box-shadow: var(--shadow-lg, 0 12px 30px rgba(0, 0, 0, 0.25));
      }
      .hw-review-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 14px 18px;
        border-bottom: 1px solid var(--border-color, #dfd0ba);
        background: var(--accent-soft, #fbf1e6);
      }
      .hw-review-modal-body {
        padding: 18px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .hw-review-dropzone {
        border: 2px dashed var(--border-strong, #c4ad8b);
        border-radius: var(--radius-md, 12px);
        padding: 22px 16px;
        text-align: center;
        background: var(--bg-page, #f5efe6);
        cursor: pointer;
        transition: border-color 0.2s ease, background-color 0.2s ease;
      }
      .hw-review-dropzone.is-dragover {
        border-color: var(--accent, #b8551b);
        background: var(--accent-soft, #fbf1e6);
      }
      .hw-review-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-weight: 600;
        font-size: 0.86rem;
      }
      .hw-review-field-hint {
        font-weight: 400;
        font-size: 0.78rem;
        color: var(--text-muted, #725c4a);
      }
      .hw-review-textarea,
      .hw-review-input {
        width: 100%;
        padding: 10px 12px;
        border-radius: var(--radius-sm, 8px);
        border: 1.5px solid var(--border-strong, #c4ad8b);
        background: var(--bg-card-inner, #fffdf9);
        color: var(--text-primary, #261b12);
        font-family: inherit;
        font-size: 0.92rem;
        box-sizing: border-box;
      }
      .hw-review-textarea {
        min-height: 82px;
        resize: vertical;
      }
      .hw-review-q-note-box {
        margin-top: 10px;
        padding: 10px 12px;
        border-radius: var(--radius-sm, 8px);
        background: var(--vi-soft, #fcf5e3);
        border: 1px solid var(--vi-border, #e3ba65);
        color: var(--text-primary, #261b12);
        font-size: 0.88rem;
      }
      .hw-review-q-note-label {
        font-weight: 700;
        font-size: 0.78rem;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        color: var(--vi-accent, #8f5810);
        margin-bottom: 4px;
      }
      .hw-review-q-note-text {
        white-space: pre-wrap;
        line-height: 1.45;
      }
      .hw-review-inline-editor {
        margin-top: 10px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .hw-review-status-msg {
        font-size: 0.84rem;
        font-weight: 600;
        color: var(--green-accent, #2d6e41);
        line-height: 1.4;
      }
      .hw-review-status-msg.is-warn {
        color: var(--amber, #b45309);
      }
      .hw-review-status-msg.is-error {
        color: var(--danger, #b83227);
      }
      @media (max-width: 639px) {
        .hw-review-banner {
          margin: 10px 12px 0;
          padding: 12px;
        }
      }
    `;
    document.head.appendChild(style);
  }

  /* ------------------------------------------------------------------------
     6. LOADER MODAL (.state.json / .zip ATTACH OR DROP)
     ------------------------------------------------------------------------ */
  function ensureLoaderModal() {
    let backdrop = document.getElementById(MODAL_ID);
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = MODAL_ID;
    backdrop.className = "hw-review-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Load Review File");

    backdrop.innerHTML = `
      <div class="hw-review-modal-card">
        <div class="hw-review-modal-header">
          <strong>📂 ${escapeHtml(t("Load Student Review", "Mở tệp xem lại bài làm"))}</strong>
          <button type="button" class="hw-review-btn" id="hwReviewModalClose" aria-label="Close">✕</button>
        </div>
        <div class="hw-review-modal-body">
          <div style="font-size:0.88rem;line-height:1.5;color:var(--text-secondary, #534031);">
            ${escapeHtml(
              t(
                "Attach a student's .state.json file or full submission .zip package to review all answers and mistakes. Attaching the .zip also enables audio playback.",
                "Đính kèm tệp .state.json hoặc gói bài nộp .zip để xem lại toàn bộ câu trả lời và lỗi sai. Đính kèm gói .zip sẽ mở luôn phần nghe lại ghi âm."
              )
            )}
          </div>
          <label class="hw-review-dropzone" id="hwReviewDropzone" for="hwReviewFileInput">
            <div style="font-size:1.5rem;margin-bottom:6px;">📦 / 🧩</div>
            <div style="font-weight:700;margin-bottom:4px;">${escapeHtml(t("Tap to choose .state.json or .zip", "Chạm để chọn tệp .state.json hoặc .zip"))}</div>
            <div style="font-size:0.8rem;color:var(--text-muted, #725c4a);">${escapeHtml(t("or drag and drop the file here", "hoặc kéo thả tệp vào đây"))}</div>
            <input type="file" id="hwReviewFileInput" accept=".json,.zip,application/json,application/zip" style="position:absolute;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;" />
          </label>
          <div id="hwReviewModalError" class="hw-review-status-msg is-error" style="display:none;"></div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const closeBtn = backdrop.querySelector("#hwReviewModalClose");
    const dropzone = backdrop.querySelector("#hwReviewDropzone");
    const fileInput = backdrop.querySelector("#hwReviewFileInput");
    const errEl = backdrop.querySelector("#hwReviewModalError");

    function close() {
      backdrop.classList.remove("is-open");
      errEl.style.display = "none";
      errEl.textContent = "";
      fileInput.value = "";
    }

    async function handleFile(file) {
      if (!file) return;
      errEl.style.display = "none";
      try {
        const parsed = await parseReviewFile(file);
        close();
        enterReviewMode(parsed);
      } catch (err) {
        errEl.textContent = err && err.message ? err.message : "Could not read review file.";
        errEl.style.display = "block";
      }
    }

    closeBtn.addEventListener("click", close);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && backdrop.classList.contains("is-open")) close();
    });

    fileInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) handleFile(e.target.files[0]);
    });

    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });

    return backdrop;
  }

  function openLoaderModal() {
    injectStyles();
    const modal = ensureLoaderModal();
    modal.classList.add("is-open");
  }

  /* ------------------------------------------------------------------------
     7. TEACHER NOTES, OPTIONAL ONLINE LINK & REVIEW LINK MINTER MODAL
     ------------------------------------------------------------------------ */
  function ensureTeacherModalBackdrop() {
    let backdrop = document.getElementById(TEACHER_MODAL_ID);
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = TEACHER_MODAL_ID;
    backdrop.className = "hw-review-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Teacher Feedback and Review Link");
    document.body.appendChild(backdrop);

    // Bind backdrop click and Escape key exactly once (prevents listener accumulation)
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        if (typeof internal.teacherSyncHandler === "function") {
          const ok = internal.teacherSyncHandler();
          if (ok === false) return;
        }
        backdrop.classList.remove("is-open");
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && backdrop.classList.contains("is-open")) {
        if (typeof internal.teacherSyncHandler === "function") {
          const ok = internal.teacherSyncHandler();
          if (ok === false) return;
        }
        backdrop.classList.remove("is-open");
      }
    });

    return backdrop;
  }

  function openTeacherModal() {
    if (!internal.currentState || !internal.teacherAuthorized) return;
    injectStyles();
    const backdrop = ensureTeacherModalBackdrop();

    const stateObj = internal.currentState;
    const summaryVal = (stateObj.teacherFeedback && stateObj.teacherFeedback.summary) || "";
    const onlineUrlVal = (stateObj.teacherFeedback && stateObj.teacherFeedback.onlineUrl) || "";

    backdrop.innerHTML = `
      <div class="hw-review-modal-card">
        <div class="hw-review-modal-header">
          <strong>✏️ ${escapeHtml(t("Teacher Feedback & Parent Link", "Nhận xét của giáo viên & Liên kết phụ huynh"))}</strong>
          <button type="button" class="hw-review-btn" id="hwTeacherClose" aria-label="Close">✕</button>
        </div>
        <div class="hw-review-modal-body">
          <div style="font-size:0.86rem;color:var(--text-secondary, #534031);line-height:1.45;">
            ${escapeHtml(
              t(
                "Add an overall comment and an optional online link here (and toggle inline question notes on the page), then copy a fresh self-contained Review Link to send to the student or parent.",
                "Thêm nhận xét chung và liên kết trang bài làm trực tuyến tùy chọn tại đây (hoặc ghi chú trực tiếp từng câu trên trang), sau đó sao chép liên kết xem lại mới để gửi cho học sinh hoặc phụ huynh."
              )
            )}
          </div>
          <label class="hw-review-field">
            <span>${escapeHtml(t("Overall Teacher Comment", "Nhận xét chung của giáo viên"))}</span>
            <textarea id="hwTeacherSummaryInput" class="hw-review-textarea" placeholder="Great effort! Review Part 2 vocabulary and listen to Paragraph 3..."></textarea>
          </label>
          <label class="hw-review-field">
            <span>🌐 ${escapeHtml(t("THIS HOMEWORK ONLINE Link (Optional)", "Liên kết XEM BÀI TRỰC TUYẾN (Tùy chọn)"))}</span>
            <input type="url" id="hwTeacherOnlineUrlInput" class="hw-review-input" placeholder="https://..." autocomplete="off" />
            <span class="hw-review-field-hint">
              ${escapeHtml(
                t(
                  "Leave blank to keep the \"THIS HOMEWORK ONLINE\" button hidden from parents. Only valid https:// or http:// links are accepted.",
                  "Để trống nếu muốn ẩn nút \"THIS HOMEWORK ONLINE\" đối với phụ huynh. Chỉ chấp nhận liên kết https:// hoặc http:// hợp lệ."
                )
              )}
            </span>
          </label>
          <div class="hw-review-actions">
            <button type="button" class="hw-review-btn hw-review-btn-green" id="hwTeacherCopyLinkBtn">🔗 ${escapeHtml(t("Save & Copy Review Link", "Lưu & Sao chép liên kết"))}</button>
            <button type="button" class="hw-review-btn hw-review-btn-primary" id="hwTeacherDownloadJsonBtn">🧩 ${escapeHtml(t("Download .state.json", "Tải .state.json"))}</button>
            <button type="button" class="hw-review-btn" id="hwTeacherToggleInlineBtn">📝 ${escapeHtml(internal.teacherMode ? t("Hide Per-Question Editors", "Ẩn ô ghi chú từng câu") : t("Edit Per-Question Notes", "Ghi chú từng câu"))}</button>
          </div>
          <div id="hwTeacherStatus" class="hw-review-status-msg" style="display:none;"></div>
        </div>
      </div>
    `;

    const summaryInput = backdrop.querySelector("#hwTeacherSummaryInput");
    const onlineUrlInput = backdrop.querySelector("#hwTeacherOnlineUrlInput");
    summaryInput.value = summaryVal;
    onlineUrlInput.value = onlineUrlVal;
    const statusEl = backdrop.querySelector("#hwTeacherStatus");

    function showTeacherStatus(msg, level) {
      statusEl.textContent = msg;
      statusEl.className = "hw-review-status-msg" + (level ? " " + level : "");
      statusEl.style.display = "block";
    }

    function syncTeacherInputsToState() {
      const rawOnlineUrl = String(onlineUrlInput.value || "").trim();
      let cleanOnlineUrl = "";
      if (rawOnlineUrl) {
        cleanOnlineUrl = sanitizeHttpUrl(rawOnlineUrl);
        if (!cleanOnlineUrl) {
          showTeacherStatus(
            t(
              "Invalid Online Homework URL: please enter a full https:// or http:// link, or leave the field blank.",
              "Liên kết trực tuyến không hợp lệ: vui lòng nhập đầy đủ https:// hoặc http://, hoặc để trống."
            ),
            "is-error"
          );
          onlineUrlInput.focus();
          return false;
        }
      }

      if (!stateObj.teacherFeedback) {
        stateObj.teacherFeedback = { summary: "", onlineUrl: "", byQuestion: {} };
      }
      stateObj.teacherFeedback.summary = summaryInput.value.trim();
      stateObj.teacherFeedback.onlineUrl = cleanOnlineUrl;

      if (internal.adapter && typeof internal.adapter.collectTeacherQuestionNotes === "function") {
        const notes = internal.adapter.collectTeacherQuestionNotes();
        if (notes && typeof notes === "object") {
          stateObj.teacherFeedback.byQuestion = sanitizeStringMap(notes);
        }
      }

      renderBanner();
      if (internal.adapter && typeof internal.adapter.renderTeacherFeedback === "function") {
        internal.adapter.renderTeacherFeedback(stateObj.teacherFeedback, internal.teacherMode);
      }
      return true;
    }

    internal.teacherSyncHandler = syncTeacherInputsToState;

    backdrop.querySelector("#hwTeacherClose").addEventListener("click", () => {
      if (syncTeacherInputsToState()) {
        backdrop.classList.remove("is-open");
      }
    });

    backdrop.querySelector("#hwTeacherToggleInlineBtn").addEventListener("click", () => {
      if (!syncTeacherInputsToState()) return;
      internal.teacherMode = !internal.teacherMode;
      syncTeacherInputsToState();
      backdrop.classList.remove("is-open");
    });

    backdrop.querySelector("#hwTeacherCopyLinkBtn").addEventListener("click", async () => {
      if (!syncTeacherInputsToState()) return;
      try {
        const built = await buildReviewUrl(stateObj, { teacherMode: false });
        const warnSuffix = built.warning ? " ⚠️ " + built.warning : "";
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(built.url);
          showTeacherStatus(
            t(
              `Copied review link (${built.urlLength} chars)! Ready to paste to parent/student.`,
              `Đã sao chép liên kết xem lại (${built.urlLength} ký tự)! Sẵn sàng gửi cho phụ huynh/học sinh.`
            ) + warnSuffix,
            built.warning ? "is-warn" : ""
          );
        } else {
          window.prompt("Copy Review Link:", built.url);
          showTeacherStatus(
            t("Review link ready.", "Liên kết xem lại đã sẵn sàng.") + warnSuffix,
            built.warning ? "is-warn" : ""
          );
        }
        if (built.hash && global.history && global.history.replaceState) {
          const teacherHash = internal.teacherAuthorized ? built.hash + "&teacher=1" : built.hash;
          global.history.replaceState(null, "", teacherHash);
        }
      } catch (err) {
        showTeacherStatus(err && err.message ? err.message : "Could not generate link.", "is-error");
      }
    });

    backdrop.querySelector("#hwTeacherDownloadJsonBtn").addEventListener("click", () => {
      if (!syncTeacherInputsToState()) return;
      const blob = createStateBlob(stateObj);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${stateObj.submissionId || "student-review"}.state.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showTeacherStatus(
        t("Downloaded updated .state.json.", "Đã tải tệp .state.json đã cập nhật."),
        ""
      );
    });

    backdrop.classList.add("is-open");
  }

  /* ------------------------------------------------------------------------
     8. REVIEW MODE BANNER
     ------------------------------------------------------------------------ */
  function removeBanner() {
    const existing = document.getElementById(BANNER_ID);
    if (existing) existing.remove();
  }

  function renderBanner() {
    removeBanner();
    if (!internal.active || !internal.currentState) return;

    const st = internal.currentState;
    const adapter = internal.adapter || {};
    const banner = document.createElement("aside");
    banner.id = BANNER_ID;
    banner.className = "hw-review-banner";
    banner.setAttribute("aria-label", "Review Mode");

    // Activity mismatch check (both activityId and activityTitle)
    const expectedId = String(adapter.activityId || "").trim().toLowerCase();
    const loadedId = String(st.activityId || "").trim().toLowerCase();
    const expectedAct = String(adapter.activityTitle || "").trim().toLowerCase();
    const loadedAct = String(st.activityTitle || "").trim().toLowerCase();
    const idMismatch = Boolean(expectedId && loadedId && expectedId !== loadedId);
    const titleMismatch = Boolean(expectedAct && loadedAct && expectedAct !== loadedAct);
    const mismatch = idMismatch || titleMismatch;

    const submittedAt = st.submittedAt
      ? new Date(st.submittedAt).toLocaleString()
      : "";
    const summaryStats = st.summary || {};
    const scoreStr = summaryStats.objectiveScore ? ` • Score: ${summaryStats.objectiveScore}` : "";
    const hasZipAudio = internal.currentArtifacts.size > 0;
    const expectedAudio = st.audioMeta ? Object.keys(st.audioMeta).length : 0;

    let audioHintHtml = "";
    if (expectedAudio > 0 && !hasZipAudio) {
      audioHintHtml = `
        <div class="hw-review-notice">
          🎙 ${escapeHtml(
            t(
              `This submission includes ${expectedAudio} audio recording(s). To listen to the recordings, tap "Attach .zip" and select the student's submission .zip file.`,
              `Bài nộp này có ${expectedAudio} bản ghi âm. Để nghe lại giọng đọc, nhấn "Đính kèm .zip" và chọn gói bài nộp .zip của học sinh.`
            )
          )}
        </div>
      `;
    } else if (hasZipAudio) {
      audioHintHtml = `
        <div class="hw-review-notice">
          🎧 ${escapeHtml(
            t(
              "Audio/media artifacts loaded from ZIP — switch to Page 1 to listen to recordings.",
              "Đã tải các bản ghi âm từ gói ZIP — chuyển sang Trang 1 để nghe lại."
            )
          )}
        </div>
      `;
    }

    const mismatchHtml = mismatch
      ? `<div class="hw-review-notice is-warn">⚠️ ${escapeHtml(
          t(
            `Activity mismatch: this review file is for "${st.activityTitle || st.activityId}", not "${adapter.activityTitle || adapter.activityId}". Answers may not align.`,
            `Lệch hoạt động: tệp xem lại này thuộc bài "${st.activityTitle || st.activityId}", không phải "${adapter.activityTitle || adapter.activityId}".`
          )
        )}</div>`
      : "";

    const teacherSummary = (st.teacherFeedback && st.teacherFeedback.summary) || "";
    const teacherSummaryHtml = teacherSummary
      ? `<div class="hw-review-teacher-summary"><strong>👩‍🏫 ${escapeHtml(t("Teacher Note", "Nhận xét của giáo viên"))}:</strong>\n${escapeHtml(teacherSummary)}</div>`
      : "";

    // Optional "THIS HOMEWORK ONLINE" button — strictly concealed unless a valid http/https URL exists
    const onlineUrl = sanitizeHttpUrl(st.teacherFeedback && st.teacherFeedback.onlineUrl);
    const onlineBtnHtml = onlineUrl
      ? `<div class="hw-review-online-row">
           <a href="${escapeHtml(onlineUrl)}" target="_blank" rel="noopener noreferrer" class="hw-review-btn hw-review-btn-green hw-review-online-btn" id="hwReviewOnlineBtn">🌐 ${escapeHtml(t("THIS HOMEWORK ONLINE", "XEM BÀI NÀY TRỰC TUYẾN"))}</a>
         </div>`
      : "";

    banner.innerHTML = `
      <div class="hw-review-banner-top">
        <div class="hw-review-badge-row">
          <span class="hw-review-pill">🔎 ${escapeHtml(t("REVIEW MODE", "CHẾ ĐỘ XEM LẠI"))}</span>
          <strong>${escapeHtml(st.studentName || "Student")}</strong>
        </div>
        <div class="hw-review-actions">
          <button type="button" class="hw-review-btn" id="hwReviewAttachBtn">📦 ${escapeHtml(hasZipAudio ? t("Load Another File", "Mở tệp khác") : t("Attach .zip / .json", "Đính kèm .zip / .json"))}</button>
          ${internal.teacherAuthorized
            ? `<button type="button" class="hw-review-btn" id="hwReviewTeacherBtn">✏️ ${escapeHtml(t("Teacher Notes", "Ghi chú GV"))}</button>`
            : ""}
          <button type="button" class="hw-review-btn hw-review-btn-primary" id="hwReviewExitBtn">↺ ${escapeHtml(t("Start Fresh", "Làm bài mới"))}</button>
        </div>
      </div>
      <div class="hw-review-meta">
        ${escapeHtml(submittedAt ? `${t("Submitted", "Nộp lúc")}: ${submittedAt}` : "")}${escapeHtml(scoreStr)}
        ${st.submissionId ? ` • ID: <code>${escapeHtml(st.submissionId)}</code>` : ""}
      </div>
      ${mismatchHtml}
      ${teacherSummaryHtml}
      ${onlineBtnHtml}
      ${audioHintHtml}
    `;

    // Mount right above <main> or at top of body
    const mainEl = document.querySelector("main") || document.body.firstElementChild;
    if (mainEl && mainEl.parentNode) {
      mainEl.parentNode.insertBefore(banner, mainEl);
    } else {
      document.body.prepend(banner);
    }

    banner.querySelector("#hwReviewAttachBtn").addEventListener("click", openLoaderModal);
    const teacherBtn = banner.querySelector("#hwReviewTeacherBtn");
    if (teacherBtn) {
      teacherBtn.addEventListener("click", openTeacherModal);
    }
    banner.querySelector("#hwReviewExitBtn").addEventListener("click", exitReviewMode);
  }

  /* ------------------------------------------------------------------------
     9. ENTER / EXIT REVIEW MODE & INITIALIZATION
     ------------------------------------------------------------------------ */
  function enterReviewMode(payload) {
    if (!payload || !payload.state) return;
    internal.active = true;
    internal.currentState = validateReviewStateShape(payload.state);
    internal.currentArtifacts = payload.artifacts instanceof Map ? payload.artifacts : new Map();
    internal.currentSource = payload.source || "file-json";
    internal.teacherAuthorized = Boolean(payload.teacherRequested || isTeacherUrlActive());
    internal.teacherMode = internal.teacherAuthorized;

    document.documentElement.classList.add("hw-review-mode");
    renderBanner();

    if (internal.adapter && typeof internal.adapter.hydrateReviewState === "function") {
      internal.adapter.hydrateReviewState(internal.currentState, internal.currentArtifacts, {
        source: internal.currentSource,
        teacherMode: internal.teacherMode
      });
    }
    if (internal.adapter && typeof internal.adapter.renderTeacherFeedback === "function") {
      internal.adapter.renderTeacherFeedback(internal.currentState.teacherFeedback, internal.teacherMode);
    }
  }

  function exitReviewMode() {
    internal.active = false;
    internal.teacherAuthorized = false;
    internal.teacherMode = false;
    internal.currentState = null;
    internal.currentSource = null;
    internal.currentArtifacts = new Map();
    internal.teacherSyncHandler = null;
    revokeTrackedUrls();
    removeBanner();
    document.documentElement.classList.remove("hw-review-mode");

    if (global.location && global.location.hash && global.location.hash.includes("review=")) {
      try {
        global.history.replaceState(null, "", global.location.pathname + global.location.search);
      } catch (e) { }
    }

    if (internal.adapter && typeof internal.adapter.resetToFreshAttempt === "function") {
      internal.adapter.resetToFreshAttempt();
    }
  }

  async function init(adapter) {
    internal.adapter = adapter || {};
    internal.bilingual = adapter && typeof adapter.bilingual === "boolean" ? adapter.bilingual : true;
    injectStyles();

    // Wire optional trigger buttons supplied by the host activity
    const triggerSelectors = Array.isArray(adapter && adapter.triggerSelectors)
      ? adapter.triggerSelectors
      : [];
    triggerSelectors.forEach(sel => {
      document.querySelectorAll(sel).forEach(el => {
        if (el.dataset.hwReviewWired) return;
        el.dataset.hwReviewWired = "1";
        el.addEventListener("click", (e) => {
          e.preventDefault();
          openLoaderModal();
        });
      });
    });

    // Listen for hash changes (bind once even if init() is called more than once)
    if (!internal.hashListenerBound) {
      internal.hashListenerBound = true;
      global.addEventListener("hashchange", async () => {
        try {
          const detected = await detectReviewFromLocation();
          if (detected) enterReviewMode(detected);
        } catch (err) {
          console.error("SovraegReview hashchange error:", err);
        }
      });
    }

    // Auto-detect #review=... or ?reviewUrl=... on initial page load
    try {
      const detected = await detectReviewFromLocation();
      if (detected) {
        enterReviewMode(detected);
        return true;
      }
    } catch (err) {
      console.error("SovraegReview load error:", err);
      const modal = ensureLoaderModal();
      const errEl = modal.querySelector("#hwReviewModalError");
      if (errEl) {
        errEl.textContent = err && err.message
          ? `Could not load review link: ${err.message}`
          : "Could not load review link. Please attach the .state.json or .zip file manually.";
        errEl.style.display = "block";
      }
      modal.classList.add("is-open");
    }
    return false;
  }

  global.SovraegReview = Object.freeze({
    VERSION,
    SCHEMA,
    init,
    encodeState,
    decodeState,
    buildReviewUrl,
    createStateBlob,
    parseReviewFile,
    detectReviewFromLocation,
    sanitizeHttpUrl,
    openLoaderModal,
    openTeacherModal,
    enterReviewMode,
    exitReviewMode,
    isActive: () => internal.active,
    isTeacherAuthorized: () => internal.teacherAuthorized,
    isTeacherMode: () => internal.teacherMode,
    getCurrentState: () => internal.currentState
  });
})(window);
