(() => {
  const WORKER_URL = "https://z2v-submit.anvilnexus.workers.dev/submit";
  const TURNSTILE_SITE_KEY = "0x4AAAAAAGa558d0IzODubB_";

  let turnstileToken = "";
  let widgetId = null;

  function loadTurnstileScript() {
    if (window.turnstile) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load Turnstile"));
      document.head.appendChild(s);
    });
  }

  function setStatus(msg, color = "#475569") {
    const el = document.getElementById("hw-status");
    if (el) {
      el.textContent = msg;
      el.style.color = color;
    }
  }

  async function mount(selector = "#sovraeg-submit-mount") {
    const host = document.querySelector(selector);
    if (!host) return;

    host.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;margin:12px 0;">
        <label style="font-weight:600;font-size:14px;">
          Class Access Code
          <input id="hw-class-code" type="text" autocomplete="off" placeholder="Enter class code"
            style="display:block;width:100%;max-width:260px;padding:10px;margin-top:4px;border:1px solid #cbd5e1;border-radius:6px;font-size:15px;" />
        </label>
        <div id="hw-turnstile"></div>
        <div id="hw-status" role="status" aria-live="polite" style="font-size:14px;font-weight:600;"></div>
      </div>
    `;

    try {
      await loadTurnstileScript();
      widgetId = window.turnstile.render("#hw-turnstile", {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => { turnstileToken = token; },
        "expired-callback": () => { turnstileToken = ""; }
      });
    } catch (err) {
      setStatus("Verification widget failed to load. Refresh or use Backup ZIP.", "#b91c1c");
    }
  }

  async function send({ config = {}, studentName, baseName, mdText, files = [] }) {
    const classCode = (document.getElementById("hw-class-code")?.value || "").trim();
    if (!classCode) {
      setStatus("Please enter the Class Access Code first.", "#b91c1c");
      throw new Error("Missing class code");
    }
    if (!turnstileToken) {
      setStatus("Please wait for the human check to complete.", "#b91c1c");
      throw new Error("Missing Turnstile token");
    }

    const form = new FormData();
    form.append("course_id", config.courseId || "GENERAL");
    form.append("activity_id", config.activityId || "activity");
    form.append("student_name", studentName || "Student");
    if (baseName) form.append("base_name", baseName);
    form.append("class_code", classCode);
    form.append("cf_turnstile_token", turnstileToken);
    form.append("md_filename", `${baseName || "submission"}.md`);
    form.append("md_text", mdText || "# Submission");

    for (const f of files) {
      if (f?.blob) form.append("files", f.blob, f.filename || "audio.m4a");
    }

    setStatus(`Uploading ${files.length} file(s)...`, "#1d4ed8");
    const res = await fetch(WORKER_URL, { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data.ok) {
      if (window.turnstile && widgetId !== null) window.turnstile.reset(widgetId);
      turnstileToken = "";
      setStatus(`Upload failed: ${data.error || res.status}. Use Backup ZIP or retry.`, "#b91c1c");
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    setStatus("Submitted successfully!", "#15803d");
    return data;
  }

  window.SovraegSubmit = { mount, send };
  document.addEventListener("DOMContentLoaded", () => mount());
})();