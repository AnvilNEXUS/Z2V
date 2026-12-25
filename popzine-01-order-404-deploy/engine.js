/* POPZINE #01: ORDER #404 — THE METRO SWAP
   ZERO-LMS Static HTML5 Interactive Zine Engine
   - Zero backend / zero accounts / localStorage persistence
   - Dual-Dial CEFR A1/A2 (?lens=a1|a2) & Express/Full pace (?pace=express|full)
   - Real <audio> with automatic Web Speech API multi-voice fallback
   - MediaRecorder with Quiet Room / Partner Verify fallback
   - HTML5 <canvas> Back-Cover Thermal Receipt (.png) exporter
*/

(function () {
  'use strict';

  let CARTRIDGE = null;
  let STATE = null;

  // Runtime ephemeral media state (never persisted to localStorage)
  const runtime = {
    activeSmudgeId: null,
    pendingReplyTokensForSmudge: null,
    feedback: null, // { type: 'ok'|'err'|'info', text: '' }
    playingClipId: null,
    audioEl: null,
    selectedStripId: null,
    selectedStationId: null,
    selectedReplyId: null,
    activeGlitchLine: null,
    activeRecorder: null,
    recordingTarget: null, // npc id or 'mom'
    recordingTimer: null,
    recordingSeconds: 0,
    recordings: {}, // id -> { url, sec }
    resetConfirm: false,
    speedSlow: false
  };

  /* ---------------- WEB AUDIO SYNTH SFX ---------------- */
  const SFX = {
    ctx: null,
    ensure() {
      if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    },
    tone(freq, start, dur, type = 'sine', gainVal = 0.12) {
      const ctx = this.ensure();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
      g.gain.setValueAtTime(gainVal, ctx.currentTime + start);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + dur);
    },
    unlock() {
      this.tone(523.25, 0, 0.14, 'triangle', 0.12);
      this.tone(783.99, 0.12, 0.22, 'triangle', 0.12);
    },
    stamp() {
      this.tone(140, 0, 0.12, 'square', 0.14);
      this.tone(90, 0.05, 0.14, 'sawtooth', 0.10);
    },
    intercom() {
      this.tone(659.25, 0, 0.28, 'sine', 0.13);
      this.tone(523.25, 0.28, 0.28, 'sine', 0.13);
      this.tone(392.00, 0.56, 0.48, 'sine', 0.14);
    }
  };

  /* ---------------- AUDIO PLAYER + WEB SPEECH FALLBACK ---------------- */
  function stopAllAudio() {
    if (runtime.audioEl) {
      runtime.audioEl.pause();
      runtime.audioEl = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    runtime.playingClipId = null;
  }

  function playClip(id, src, text, baseRate, voicePitch = 1.0, onEnd) {
    if (runtime.playingClipId === id) {
      stopAllAudio();
      render();
      return;
    }
    stopAllAudio();
    runtime.playingClipId = id;
    render();

    const effectiveRate = runtime.speedSlow ? Math.max(0.75, baseRate * 0.85) : baseRate;

    const finish = () => {
      if (runtime.playingClipId === id) {
        runtime.playingClipId = null;
        if (onEnd) onEnd();
        render();
      }
    };

    const speakFallback = () => {
      if (!('speechSynthesis' in window)) {
        setTimeout(finish, 2200);
        return;
      }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.rate = effectiveRate;
      u.pitch = voicePitch;
      u.onend = finish;
      u.onerror = finish;
      window.speechSynthesis.speak(u);
    };

    // Try real MP3 first; if unavailable (prototype mode), immediately fall back to Web Speech TTS
    if (src && !window.__POPZINE_OFFLINE_TTS_ONLY__) {
      const a = new Audio(src);
      a.playbackRate = effectiveRate;
      runtime.audioEl = a;
      a.onended = finish;
      a.onerror = () => {
        runtime.audioEl = null;
        speakFallback();
      };
      a.play().catch(() => {
        runtime.audioEl = null;
        speakFallback();
      });
    } else {
      speakFallback();
    }
  }

  /* ---------------- MEDIA RECORDER WITH GRACEFUL FALLBACK ---------------- */
  function getSupportedMime() {
    if (!window.MediaRecorder) return '';
    const candidates = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'];
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) return c;
    }
    return '';
  }

  async function toggleRecord(targetId, maxSec, onRecorded) {
    if (runtime.recordingTarget === targetId && runtime.activeRecorder) {
      runtime.activeRecorder.stop();
      return;
    }
    if (runtime.activeRecorder) {
      runtime.activeRecorder.stop();
    }
    stopAllAudio();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      activateQuietFallback('Microphone not available on this browser—switched to Quiet Room / Partner Verify mode!');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = getSupportedMime();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const chunks = [];
      runtime.activeRecorder = recorder;
      runtime.recordingTarget = targetId;
      runtime.recordingSeconds = 0;

      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        clearInterval(runtime.recordingTimer);
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: mime || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        const dur = Math.max(1, runtime.recordingSeconds);
        runtime.recordings[targetId] = { url, sec: dur };
        runtime.activeRecorder = null;
        runtime.recordingTarget = null;
        if (onRecorded) onRecorded(dur);
        SFX.unlock();
        render();
      };

      recorder.start();
      render();
      runtime.recordingTimer = setInterval(() => {
        runtime.recordingSeconds += 1;
        if (runtime.recordingSeconds >= maxSec && runtime.activeRecorder) {
          runtime.activeRecorder.stop();
        } else {
          render();
        }
      }, 1000);
    } catch (err) {
      activateQuietFallback('Mic permission blocked or missing—Quiet Room / Partner Mode is ready so you can keep playing!');
    }
  }

  function activateQuietFallback(msg) {
    STATE.quietMode = true;
    runtime.feedback = { type: 'info', text: msg };
    saveState();
    render();
  }

  /* ---------------- STATE MANAGEMENT ---------------- */
  function defaultState(lens, pace) {
    return {
      lens,
      pace,
      startedAt: Date.now(),
      completedAt: null,
      currentBeat: 1,
      completedBeats: [],
      alias: 'An',
      quietMode: false,
      unlockedClues: [],
      beatData: {
        1: { solvedSmudges: [], chatLog: [] },
        2: { lockedClips: [], playedClips: [], openScripts: [] },
        3: { slots: {}, bonusWordSolved: false, bonusWordPicked: null },
        4: { slashedStops: [], pinnedStop: null, selectedExit: null },
        5: { matched: {}, trapRejected: false, recordedIds: [] },
        6: { foundItems: [], missingItem: '', place: '', time: '', blanks: {}, noteText: '', attempts: 0, submitted: false },
        7: { streetTiles: [], gateTiles: [], blanks: { alley_num: '', gate_color: '', bell_rings: '' }, addressSolved: false, fixedGlitches: [], peekedZalo: false },
        8: { recorded: false, recordedSec: 0, selfChecks: [], voiceSent: false, confidence: null }
      }
    };
  }

  function parseParams() {
    const p = new URLSearchParams(window.location.search);
    const lens = (p.get('lens') || '').toLowerCase();
    const pace = (p.get('pace') || '').toLowerCase();
    return {
      lens: lens === 'a1' || lens === 'a2' ? lens : null,
      pace: pace === 'express' || pace === 'full' ? pace : null
    };
  }

  function loadState() {
    const key = CARTRIDGE.defaults.storageKey;
    const params = parseParams();
    let saved = null;
    try {
      const raw = localStorage.getItem(key);
      if (raw) saved = JSON.parse(raw);
    } catch (e) {}

    const targetLens = params.lens || (saved && saved.lens) || CARTRIDGE.defaults.lens;
    const targetPace = params.pace || (saved && saved.pace) || CARTRIDGE.defaults.pace;

    if (saved && saved.lens === targetLens) {
      saved.pace = targetPace;
      STATE = saved;
    } else {
      STATE = defaultState(targetLens, targetPace);
    }
    initBeat3Prelocks();
    saveState();
  }

  function initBeat3Prelocks() {
    const b3 = CARTRIDGE.beats[2].lenses[STATE.lens];
    const d3 = STATE.beatData[3];
    if (b3.prelockedSlotIds && b3.prelockedSlotIds.length) {
      b3.prelockedSlotIds.forEach((slotNum) => {
        if (!d3.slots[slotNum]) {
          const st = b3.strips.find((x) => x.correctSlot === slotNum);
          if (st) d3.slots[slotNum] = st.id;
        }
      });
    }
  }

  function saveState() {
    try {
      localStorage.setItem(CARTRIDGE.defaults.storageKey, JSON.stringify(STATE));
    } catch (e) {}
  }

  function addClue(clueObj) {
    if (!clueObj) return;
    if (!STATE.unlockedClues.some((c) => c.id === clueObj.id)) {
      STATE.unlockedClues.push(clueObj);
      SFX.unlock();
    }
  }

  function markBeatComplete(beatId) {
    if (!STATE.completedBeats.includes(beatId)) {
      STATE.completedBeats.push(beatId);
    }
    const beat = CARTRIDGE.beats.find((b) => b.id === beatId);
    if (beat && beat.unlocksClues) {
      beat.unlocksClues.forEach(addClue);
    }
    if (beatId === 8 && !STATE.completedAt) {
      STATE.completedAt = Date.now();
    }
    saveState();
  }

  function isBeatComplete(beatId) {
    return STATE.completedBeats.includes(beatId);
  }

  function goToBeat(beatId) {
    stopAllAudio();
    runtime.feedback = null;
    runtime.activeSmudgeId = null;
    runtime.pendingReplyTokensForSmudge = null;
    runtime.selectedStripId = null;
    runtime.selectedStationId = null;
    runtime.selectedReplyId = null;
    runtime.activeGlitchLine = null;
    STATE.currentBeat = beatId;
    saveState();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatElapsed() {
    const end = STATE.completedAt || Date.now();
    const sec = Math.max(1, Math.floor((end - STATE.startedAt) / 1000));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  /* ---------------- CLUE POCKET RENDERER ---------------- */
  function renderCluePocketHTML() {
    const beat = CARTRIDGE.beats[STATE.currentBeat - 1];
    let html = `<div class="clipboard-card">
      <div class="clipboard-tape"></div>
      <h3 class="clipboard-title">📌 Clue Pocket (${STATE.unlockedClues.length})</h3>`;

    // Beat 2 live lock slots (anti-spoiler: stay locked until clip solved)
    if (STATE.currentBeat === 2) {
      const clips = beat.lenses[STATE.lens].clips;
      clips.forEach((c, idx) => {
        const unlocked = STATE.unlockedClues.find((u) => u.id === c.clue.id);
        if (unlocked) {
          html += `<div class="clue-item"><span class="clue-label">Clip ${idx + 1} · ${esc(unlocked.label)}</span>${esc(unlocked.value)}</div>`;
        } else {
          html += `<div class="clue-item locked">🔒 Clip ${idx + 1} — Listen & lock clue</div>`;
        }
      });
    }

    const otherClues = STATE.currentBeat === 2
      ? STATE.unlockedClues.filter((u) => !u.id.startsWith('c2_'))
      : STATE.unlockedClues;

    if (otherClues.length === 0 && STATE.currentBeat !== 2) {
      html += `<div class="clue-empty">Clues you uncover will pin here automatically—zero spoilers!</div>`;
    } else if (otherClues.length > 0) {
      if (STATE.currentBeat === 2) {
        html += `<details style="margin-top:8px;"><summary style="font-size:12px;font-weight:700;cursor:pointer;">Earlier Clues (${otherClues.length})</summary><div style="margin-top:6px;">`;
      }
      otherClues.slice().reverse().forEach((c) => {
        html += `<div class="clue-item"><span class="clue-label">${esc(c.label)}</span>${esc(c.value)}</div>`;
      });
      if (STATE.currentBeat === 2) html += `</div></details>`;
    }

    html += `</div>`;
    return html;
  }

  /* ---------------- BEAT 1: SMUDGED FRIDGE NOTE & ZALO ---------------- */
  function renderBeat1(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[1];

    // Auto-select first unsolved smudge
    if (!runtime.activeSmudgeId || d.solvedSmudges.includes(runtime.activeSmudgeId)) {
      const next = lensCfg.smudges.find((s) => !d.solvedSmudges.includes(s.id));
      runtime.activeSmudgeId = next ? next.id : null;
    }

    // Gloss pills
    let glossHtml = `<div class="gloss-bar">`;
    lensCfg.glossWords.forEach((w) => {
      const entry = CARTRIDGE.vocabSpine.find((v) => v.word === w);
      if (entry) {
        const tip = lensCfg.showViGloss ? `${entry.word} = ${entry.a1GlossVi}` : `${entry.word}: ${entry.a2HintEn}`;
        glossHtml += `<button class="gloss-pill" type="button" data-action="toast-gloss" data-tip="${esc(tip)}">💡 ${esc(entry.word)}</button>`;
      }
    });
    glossHtml += `</div>`;

    // Fridge note with interactive smudges
    let noteHtml = `<div class="fridge-note">`;
    beat.fridgeNoteTemplate.forEach((line) => {
      let rendered = esc(line);
      lensCfg.smudges.forEach((s) => {
        const solved = d.solvedSmudges.includes(s.id);
        const active = runtime.activeSmudgeId === s.id;
        const token = `{{${s.id}}}`;
        if (rendered.includes(token)) {
          const btn = solved
            ? `<span class="smudge-btn solved">✓ ${esc(s.revealedText)}</span>`
            : `<button type="button" class="smudge-btn ${active ? 'active' : ''}" data-action="b1-focus" data-id="${s.id}">☕ ${esc(s.placeholder)}</button>`;
          rendered = rendered.replace(token, btn);
        }
      });
      noteHtml += `<p>${rendered}</p>`;
    });
    noteHtml += `</div>`;

    // Zalo chat log
    let feedHtml = `<div class="bubble npc"><span class="bubble-sender">${esc(beat.zaloIntro.sender)}</span>${esc(beat.zaloIntro.text)}</div>`;
    d.chatLog.forEach((m) => {
      if (m.role === 'user') {
        feedHtml += `<div class="bubble user">${esc(m.text)}</div>`;
      } else if (m.pendingTokenSmudge && !d.solvedSmudges.includes(m.pendingTokenSmudge)) {
        const sObj = lensCfg.smudges.find((s) => s.id === m.pendingTokenSmudge);
        let txt = esc(sObj.grandpaReply);
        sObj.selectableTokens.forEach((tk, idx) => {
          const escapedTk = esc(tk.text);
          txt = txt.replace(escapedTk, `<button type="button" class="token-btn" data-action="b1-token" data-smudge="${sObj.id}" data-idx="${idx}">${escapedTk}</button>`);
        });
        feedHtml += `<div class="bubble npc"><span class="bubble-sender">Ông Nội · Tap the right fact:</span>${txt}</div>`;
      } else {
        feedHtml += `<div class="bubble npc"><span class="bubble-sender">Ông Nội</span>${esc(m.text)}</div>`;
      }
    });

    // Zalo actions
    let actionsHtml = '';
    const activeSmudge = lensCfg.smudges.find((s) => s.id === runtime.activeSmudgeId);
    if (d.solvedSmudges.length === 3) {
      actionsHtml = `<div style="font-size:13px;font-weight:700;color:var(--accent-teal);">✓ All 3 coffee smudges uncovered! Ready for Thao Dien Station.</div>`;
    } else if (runtime.pendingReplyTokensForSmudge) {
      actionsHtml = `<div style="font-size:13px;font-weight:700;color:var(--accent-coral);">👆 Tap the exact correct fact inside Grandpa's reply above!</div>`;
    } else if (activeSmudge) {
      actionsHtml += `<div style="font-size:12px;font-weight:700;color:var(--ink-muted);">Asking about: <strong>${esc(activeSmudge.placeholder)}</strong></div>`;
      if (STATE.lens === 'a1') {
        activeSmudge.questionOptions.forEach((opt) => {
          actionsHtml += `<button type="button" class="btn btn-sm" data-action="b1-ask-a1" data-smudge="${activeSmudge.id}" data-opt="${opt.id}">💬 ${esc(opt.text)}</button>`;
        });
      } else {
        lensCfg.sharedQuestionPool.forEach((q) => {
          const alreadyUsed = q.targetSmudge && d.solvedSmudges.includes(q.targetSmudge);
          actionsHtml += `<button type="button" class="btn btn-sm" ${alreadyUsed ? 'disabled' : ''} data-action="b1-ask-a2" data-qid="${q.id}">💬 ${esc(q.text)}</button>`;
        });
      }
    }

    return `${glossHtml}${noteHtml}
      <div class="zalo-box">
        <div class="zalo-header"><span>Zalo · Ông Nội (Grandpa)</span><span>Online ●</span></div>
        <div class="zalo-feed" id="zaloFeed">${feedHtml}</div>
        <div class="zalo-actions">${actionsHtml}</div>
      </div>`;
  }

  /* ---------------- BEAT 2: 3 VOICE RECORDINGS ---------------- */
  function renderBeat2(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[2];

    let html = `<div style="display:flex;justify-content:flex-end;margin-bottom:8px;">
      <button type="button" class="btn btn-sm btn-amber" data-action="toggle-speed">
        🐢 Speed: ${runtime.speedSlow ? '0.85× Slow' : (STATE.lens === 'a1' ? '0.90× Clear' : '1.08× Natural')}
      </button>
    </div>`;

    lensCfg.clips.forEach((clip, idx) => {
      const locked = d.lockedClips.includes(clip.id);
      const played = d.playedClips.includes(clip.id);
      const scriptOpen = d.openScripts.includes(clip.id);
      const isPlaying = runtime.playingClipId === clip.id;
      const canShowScript = lensCfg.transcriptPolicy === 'always_toggleable' || played || locked;

      html += `<div class="clip-card ${locked ? 'locked-ok' : ''}">
        <div class="clip-top">
          <div>
            <strong>${idx + 1}. ${esc(clip.speaker)}</strong>
            <div style="font-size:11.5px;color:var(--ink-muted);">${esc(clip.role)} · ~${clip.durationSec}s</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="btn btn-sm ${isPlaying ? 'btn-coral' : 'btn-primary'}" data-action="b2-play" data-id="${clip.id}">
              ${isPlaying ? '⏹ Stop' : '▶ Play'}
            </button>
            <button type="button" class="btn btn-sm" ${canShowScript ? '' : 'disabled'} data-action="b2-script" data-id="${clip.id}" title="${canShowScript ? 'Toggle transcript' : 'Play clip once to unlock script'}">
              ${scriptOpen ? 'Hide Script' : (canShowScript ? 'Script' : '🔒 Script')}
            </button>
          </div>
        </div>
        <div class="waveform ${isPlaying ? 'playing' : ''}">${'<span></span>'.repeat(18)}</div>`;

      if (scriptOpen) {
        html += `<div class="transcript-box">“${esc(clip.transcript)}”</div>`;
      }

      html += `<div style="font-size:13px;font-weight:700;margin-top:6px;">${esc(clip.question)}</div>
        <div class="choice-grid">`;
      clip.options.forEach((opt) => {
        const isCorrectLocked = locked && opt.correct;
        html += `<button type="button" class="choice-btn ${isCorrectLocked ? 'selected-ok' : ''}" ${locked ? 'disabled' : ''} data-action="b2-answer" data-clip="${clip.id}" data-opt="${opt.id}">
          ${opt.icon ? opt.icon + ' ' : ''}${esc(opt.text)} ${isCorrectLocked ? '✓' : ''}
        </button>`;
      });
      html += `</div></div>`;
    });

    return html;
  }

  /* ---------------- BEAT 3: TORN ARTICLE SORTER ---------------- */
  function highlightConnectors(text, connectors) {
    let out = esc(text);
    (connectors || []).forEach((c) => {
      const re = new RegExp(`\\b(${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`, 'g');
      out = out.replace(re, '<span class="connector-hl">$1</span>');
    });
    return out;
  }

  function renderBeat3(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[3];
    const totalSlots = lensCfg.strips.length;
    const placedIds = Object.values(d.slots);
    const allPlaced = placedIds.length === totalSlots;
    const allOrderCorrect = allPlaced && lensCfg.strips.every((s) => d.slots[s.correctSlot] === s.id);

    let html = `<div class="slot-list">`;
    for (let i = 1; i <= totalSlots; i++) {
      const stripId = d.slots[i];
      const strip = stripId ? lensCfg.strips.find((s) => s.id === stripId) : null;
      const prelocked = (lensCfg.prelockedSlotIds || []).includes(i);
      const slotCorrect = allOrderCorrect || prelocked;

      html += `<div class="drop-slot ${strip ? 'filled' : ''} ${runtime.selectedStripId && !strip ? 'ready' : ''} ${slotCorrect && strip ? 'correct' : ''}" data-action="b3-slot" data-slot="${i}">
        <div class="slot-num">${i}</div>`;

      if (strip) {
        if (allOrderCorrect && lensCfg.requireBonusWordTap && !d.bonusWordSolved) {
          // Render clickable words for A2 bonus proof tap
          const words = strip.text.split(/(\s+)/).map((tok) => {
            if (!tok.trim()) return tok;
            const clean = tok.toLowerCase().replace(/[^a-z]/g, '');
            return `<span class="word-tap" data-action="b3-bonus-word" data-word="${esc(clean)}">${esc(tok)}</span>`;
          }).join('');
          html += `<div style="flex:1;font-size:13.5px;">${words}</div>`;
        } else {
          const content = lensCfg.highlightConnectors ? highlightConnectors(strip.text, strip.connectors) : esc(strip.text);
          html += `<div style="flex:1;font-size:13.5px;${strip.style === 'red_pen' ? 'color:#9A1E15;font-style:italic;font-weight:600;' : ''}">${content}
            ${prelocked ? ' <span style="font-size:11px;font-weight:800;color:var(--accent-teal);">[LOCKED]</span>' : (!allOrderCorrect ? ' <span style="font-size:11px;color:var(--ink-muted);">(tap to remove)</span>' : '')}
          </div>`;
        }
      } else {
        html += `<div style="flex:1;font-size:13px;color:var(--ink-muted);align-self:center;">
          ${runtime.selectedStripId ? '👉 Tap here to place selected strip in Slot ' + i : 'Slot ' + i + ' — Empty'}
        </div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;

    if (!allOrderCorrect) {
      const remaining = lensCfg.initialTrayOrder.filter((id) => !placedIds.includes(id));
      html += `<div class="strip-tray">
        <div style="font-size:12px;font-weight:800;text-transform:uppercase;color:var(--ink-muted);">Torn Paper Scraps (Tap one, then tap a slot above)</div>`;
      if (remaining.length === 0) {
        html += `<div style="font-size:13px;color:var(--ink-muted);">All strips placed! Click <strong>Check Article Order</strong> below.</div>`;
      } else {
        remaining.forEach((id) => {
          const st = lensCfg.strips.find((s) => s.id === id);
          const content = lensCfg.highlightConnectors ? highlightConnectors(st.text, st.connectors) : esc(st.text);
          html += `<button type="button" class="strip-card ${st.style === 'red_pen' ? 'red-pen' : ''} ${runtime.selectedStripId === id ? 'selected' : ''}" data-action="b3-pick" data-id="${id}">
            ${content}
          </button>`;
        });
      }
      html += `</div>
      <div style="margin-top:10px;display:flex;gap:8px;">
        <button type="button" class="btn btn-primary btn-block" ${allPlaced ? '' : 'disabled'} data-action="b3-check">✓ Check Article Order</button>
      </div>`;
    } else if (lensCfg.requireBonusWordTap && !d.bonusWordSolved) {
      html += `<div class="feedback info">🔍 ${esc(lensCfg.bonusPrompt)}</div>`;
    } else {
      html += `<div class="feedback ok">✓ Article rebuilt! Now you know how many stops to count—head to the Metro Line 1 map!</div>`;
    }

    return html;
  }

  /* ---------------- BEAT 4: METRO LINE 1 MAP & EXIT ---------------- */
  function renderBeat4(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[4];
    const stopPinned = d.pinnedStop === 'opera_house';

    let html = '';
    if (lensCfg.showDirectionBanner) {
      html += `<div class="direction-banner">${esc(lensCfg.directionBannerText)}</div>`;
    }

    html += `<div class="metro-track-scroll"><div class="metro-track"><div class="metro-rail"></div>`;
    beat.stationsWestToEast.forEach((st) => {
      const isSlashed = d.slashedStops.includes(st.id);
      const isPinned = d.pinnedStop === st.id;
      const isSel = runtime.selectedStationId === st.id;
      let dotContent = lensCfg.showStationIcons ? st.icon : (st.isStart ? '★' : '●');
      if (isSlashed) dotContent = '✕';
      if (isPinned) dotContent = '📍';

      html += `<button type="button" class="station-node ${st.isStart ? 'start' : ''} ${isSlashed ? 'slashed' : ''} ${isPinned ? 'pinned' : ''} ${isSel ? 'selected' : ''}" data-action="b4-select" data-id="${st.id}">
        <span class="station-dot">${dotContent}</span>
        <span class="station-name">${esc(st.name)}</span>
        <span class="station-vi">${esc(st.viName)}</span>
      </button>`;
    });
    html += `</div></div>`;

    if (!stopPinned) {
      const sel = beat.stationsWestToEast.find((s) => s.id === runtime.selectedStationId);
      html += `<div class="station-action-bar">
        <span style="font-size:13px;">${sel ? 'Selected: <strong>' + esc(sel.name) + '</strong>' : '👆 Tap any station on Line 1 above'}</span>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm" ${sel && !sel.isStart ? '' : 'disabled'} data-action="b4-slash">✕ Rule Out</button>
          <button type="button" class="btn btn-sm btn-primary" ${sel ? '' : 'disabled'} data-action="b4-pin">📍 Pin Destination</button>
        </div>
      </div>`;
    }

    html += `<div class="checklist-mini"><strong>Route Clues:</strong><ul>${beat.clueChecklist.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>`;

    if (stopPinned) {
      html += `<div style="margin-top:12px;padding:12px;border:var(--border-ink);border-radius:var(--radius-md);background:var(--accent-teal-soft);">
        <strong style="display:block;margin-bottom:6px;">🏛️ Part B — Choose the Opera House Station Exit:</strong>
        <div class="choice-grid">`;
      lensCfg.exits.forEach((ex) => {
        const picked = d.selectedExit === ex.id;
        html += `<button type="button" class="choice-btn ${picked ? 'selected-ok' : ''}" ${d.selectedExit ? 'disabled' : ''} data-action="b4-exit" data-id="${ex.id}">
          <strong>${esc(ex.label)}:</strong> ${esc(ex.text)} ${picked ? '✓' : ''}
        </button>`;
      });
      html += `</div></div>`;
    }

    return html;
  }

  /* ---------------- BEAT 5: THREE STATION ENCOUNTERS ---------------- */
  function renderBeat5(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[5];
    const reqRecs = STATE.pace === 'express' ? beat.speakingRules.requiredRecordingsExpress : beat.speakingRules.requiredRecordingsFull;
    const allMatched = beat.npcs.every((n) => d.matched[n.id] === n.correctReplyId) && (!lensCfg.includeBluntTrap || d.trapRejected);

    let html = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
      <span style="font-size:12px;font-weight:700;color:var(--ink-muted);">
        Speaking Goal (${STATE.pace.toUpperCase()}): ${d.recordedIds.length} / ${reqRecs} line${reqRecs > 1 ? 's' : ''}
      </span>
      <button type="button" class="btn btn-sm ${STATE.quietMode ? 'btn-amber' : ''}" data-action="toggle-quiet">
        ${STATE.quietMode ? '🔇 Quiet / Partner Mode: ON' : '🎙️ Mic Mode (Tap for Quiet Room)'}
      </button>
    </div>`;

    // NPC cards
    beat.npcs.forEach((npc) => {
      const matchedReplyId = d.matched[npc.id];
      const rep = matchedReplyId ? lensCfg.replies.find((r) => r.id === matchedReplyId) : null;
      const isSpoken = d.recordedIds.includes(npc.id);
      const isRec = runtime.recordingTarget === npc.id;
      const recObj = runtime.recordings[npc.id];
      const isModelPlaying = runtime.playingClipId === 'model_' + npc.id;

      html += `<div class="npc-card ${rep ? 'matched' : ''}">
        <div class="npc-top">
          <div><strong>${esc(npc.name)}</strong> <span style="font-size:12px;color:var(--ink-muted);">· ${esc(npc.role)}</span></div>
          <span class="register-tag">${esc(npc.registerCue)}</span>
        </div>`;

      if (!rep) {
        html += `<button type="button" class="reply-drop" data-action="b5-assign" data-npc="${npc.id}">
          ${runtime.selectedReplyId ? '👉 Tap to assign selected line to ' + esc(npc.name) : 'Select a reply card below to match ' + esc(npc.name)}
        </button>`;
      } else {
        html += `<div class="reply-drop filled">“${rep.stressHtml}”</div>`;
        if (allMatched) {
          html += `<div class="speak-bar">
            <button type="button" class="btn btn-sm" data-action="b5-model" data-npc="${npc.id}">
              ${isModelPlaying ? '⏹ Stop' : '🔊 Hear Model'}
            </button>`;
          if (STATE.quietMode) {
            html += `<button type="button" class="btn btn-sm ${isSpoken ? 'btn-primary' : 'btn-amber'}" data-action="b5-partner" data-npc="${npc.id}">
              ${isSpoken ? '✓ Partner Confirmed' : '🗣️ Read to Partner → Confirm ✓'}
            </button>`;
          } else {
            html += `<button type="button" class="btn btn-sm ${isRec ? 'btn-coral' : (isSpoken ? 'btn-primary' : 'btn-amber')}" data-action="b5-record" data-npc="${npc.id}">
              ${isRec ? `⏹ Stop (${runtime.recordingSeconds}/${beat.speakingRules.maxRecordSec}s)` : (isSpoken ? '🎙️ Re-record ✓' : '🎙️ Record (max 8s)')}
            </button>`;
            if (recObj) {
              html += `<button type="button" class="btn btn-sm" data-action="play-rec" data-id="${npc.id}">▶ Listen (${recObj.sec}s)</button>`;
            }
          }
          html += `</div>`;
        }
        if (isSpoken) {
          html += `<div class="payoff-bubble"><strong>${esc(npc.name)}:</strong> “${esc(npc.payoffBubble)}”</div>`;
        }
      }
      html += `</div>`;
    });

    // A2 Blunt trap bin
    if (lensCfg.includeBluntTrap && !allMatched) {
      html += `<button type="button" class="trash-bin ${d.trapRejected ? 'done' : ''}" data-action="b5-trash">
        ${d.trapRejected ? '🗑️ Blunt Command Trashed ✓' : (runtime.selectedReplyId ? '🗑️ Tap here to TRASH the "too blunt" line' : '🗑️ Too Blunt? Select the rude card and tap here to trash it')}
      </button>`;
    }

    // Remaining reply bank
    if (!allMatched) {
      const assignedIds = Object.values(d.matched);
      const pool = lensCfg.initialReplyOrder.filter((id) => {
        if (id === 'rep_blunt') return !d.trapRejected;
        return !assignedIds.includes(id);
      });
      html += `<div class="strip-tray">
        <div style="font-size:12px;font-weight:800;text-transform:uppercase;color:var(--ink-muted);">Reply Bank (Tap a line, then tap the matching person)</div>`;
      pool.forEach((id) => {
        const obj = id === 'rep_blunt' ? lensCfg.bluntTrap : lensCfg.replies.find((r) => r.id === id);
        html += `<button type="button" class="strip-card ${runtime.selectedReplyId === id ? 'selected' : ''}" data-action="b5-pick" data-id="${id}">
          “${esc(obj.text)}”
        </button>`;
      });
      html += `</div>`;
    }

    return html;
  }

  /* ---------------- BEAT 6: LOST-ITEM REPORT TAG ---------------- */
  function evaluateA2Note(text, valSpec) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    const targetRe = new RegExp(valSpec.targetWordRegex, 'gi');
    const matches = (text.match(targetRe) || []).map((m) => m.toLowerCase().replace(/ped$|ping$|s$/, ''));
    const distinctTargets = new Set(matches).size;
    const pastRe = new RegExp(valSpec.pastSimpleRegex, 'i');
    return {
      enoughWords: words.length >= valSpec.minWords,
      enoughTargets: distinctTargets >= valSpec.minDistinctTargetWords,
      hasPast: pastRe.test(text)
    };
  }

  function renderBeat6(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const spec = beat.formSpec;
    const d = STATE.beatData[6];

    let html = `<div class="form-group">
      <label class="form-label" for="aliasInput">1. Reporter Name / Alias (prints on your final receipt)</label>
      <input id="aliasInput" class="input-zine" type="text" maxlength="20" value="${esc(STATE.alias)}" data-action="b6-alias" placeholder="An" />
    </div>`;

    html += `<div class="form-group">
      <label class="form-label">2. Found Items inside Bag #404 (Choose 2)</label>
      <div class="chip-row">`;
    spec.foundItemOptions.forEach((opt) => {
      const active = d.foundItems.includes(opt.id);
      html += `<button type="button" class="chip-toggle ${active ? 'active' : ''}" data-action="b6-found" data-id="${opt.id}">${active ? '✓ ' : ''}${esc(opt.label)}</button>`;
    });
    html += `</div></div>`;

    html += `<div class="form-group">
      <label class="form-label" for="missingSel">3. Missing Item</label>
      <select id="missingSel" class="select-zine" data-action="b6-missing">
        <option value="">-- Choose missing item --</option>
        ${spec.missingItemOptions.map((o) => `<option value="${o.id}" ${d.missingItem === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
      </select>
    </div>`;

    html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;" class="form-group">
      <div>
        <label class="form-label" for="placeSel">4a. Swap Location</label>
        <select id="placeSel" class="select-zine" data-action="b6-place">
          <option value="">-- Station --</option>
          ${spec.placeOptions.map((p) => `<option value="${esc(p)}" ${d.place === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="form-label" for="timeSel">4b. Swap Time</label>
        <select id="timeSel" class="select-zine" data-action="b6-time">
          <option value="">-- Time --</option>
          ${spec.timeOptions.map((t) => `<option value="${esc(t)}" ${d.time === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
      </div>
    </div>`;

    html += `<div class="form-group"><label class="form-label">5. What Happened?</label>`;
    if (lensCfg.noteMode === 'tap_blanks') {
      let tpl = esc(lensCfg.blanksTemplate);
      lensCfg.blanks.forEach((b) => {
        const chosen = d.blanks[b.id] || '';
        const chips = b.options.map((opt) =>
          `<button type="button" class="chip-toggle ${chosen === opt ? 'active' : ''}" style="padding:2px 8px;font-size:12px;" data-action="b6-blank" data-bid="${b.id}" data-val="${esc(opt)}">${esc(opt)}</button>`
        ).join(' / ');
        tpl = tpl.replace(`{{${b.id}}}`, `<span style="display:inline-flex;gap:3px;vertical-align:middle;margin:2px;">[${chips}]</span>`);
      });
      html += `<div style="background:var(--bg-inset);border:1.5px solid var(--ink-primary);border-radius:var(--radius-sm);padding:10px;line-height:2.1;font-size:14px;">${tpl}</div>`;
    } else {
      const checks = evaluateA2Note(d.noteText, lensCfg.validation);
      html += `<textarea id="b6Note" class="textarea-zine" rows="3" maxlength="${lensCfg.maxLength}" placeholder="${esc(lensCfg.placeholder)}" data-action="b6-note">${esc(d.noteText)}</textarea>
        <div class="pill-status-row">
          <span class="status-pill ${checks.enoughTargets ? 'pass' : ''}">${checks.enoughTargets ? '✓' : '○'} 2+ Story Words</span>
          <span class="status-pill ${checks.hasPast ? 'pass' : ''}">${checks.hasPast ? '✓' : '○'} Past Simple Verb</span>
          <span class="status-pill ${checks.enoughWords ? 'pass' : ''}">${checks.enoughWords ? '✓' : '○'} Complete Sentence (6+ words)</span>
        </div>`;
    }
    html += `</div>`;

    html += `<button type="button" class="btn btn-primary btn-block" data-action="b6-submit">
      ${d.submitted ? '✓ Tag Submitted — Leo Paged on Intercom!' : '📢 SUBMIT TAG & PAGE LEO →'}
    </button>`;

    return html;
  }

  /* ---------------- BEAT 7: GRABEXPRESS & REDLINE STAMP ---------------- */
  function renderBeat7(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[7];
    const allGlitchesFixed = d.fixedGlitches.length === beat.glitches.length;
    const readyToBook = d.addressSolved && allGlitchesFixed;

    let html = `<div class="grab-shell">
      <div class="grab-header">
        <span>🛵 GrabExpress · Drop-Off</span>
        <button type="button" class="btn btn-sm" style="background:#FFFDF8;color:var(--ink-primary);" data-action="b7-peek">👀 Peek Zalo Chat</button>
      </div>
      <div class="grab-body">
        <div style="font-size:12px;font-weight:800;text-transform:uppercase;color:var(--ink-muted);margin-bottom:6px;">
          Part A · Grandpa's Drop-Off Details ${d.addressSolved ? '<span style="color:var(--accent-teal);">✓ VERIFIED</span>' : ''}
        </div>`;

    if (lensCfg.addressMode === 'tile_assembly') {
      const t = lensCfg.addressTiles;
      html += `<div style="margin-bottom:8px;">
        <div style="font-size:12.5px;font-weight:700;margin-bottom:4px;">Street Address: <code>${esc(d.streetTiles.join(' ') || 'Tap 2 tiles below...')}</code></div>
        <div class="chip-row">
          ${t.streetPool.map((tile) => {
            const on = d.streetTiles.includes(tile);
            return `<button type="button" class="chip-toggle ${on ? 'active' : ''}" ${d.addressSolved ? 'disabled' : ''} data-action="b7-tile" data-group="street" data-val="${esc(tile)}">${esc(tile)}</button>`;
          }).join('')}
        </div>
      </div>
      <div style="margin-bottom:8px;">
        <div style="font-size:12.5px;font-weight:700;margin-bottom:4px;">Gate Note: <code>${esc(d.gateTiles.join(' ') || 'Tap 2 tiles below...')}</code></div>
        <div class="chip-row">
          ${t.gatePool.map((tile) => {
            const on = d.gateTiles.includes(tile);
            return `<button type="button" class="chip-toggle ${on ? 'active' : ''}" ${d.addressSolved ? 'disabled' : ''} data-action="b7-tile" data-group="gate" data-val="${esc(tile)}">${esc(tile)}</button>`;
          }).join('')}
        </div>
      </div>`;
      if (!d.addressSolved) {
        html += `<button type="button" class="btn btn-sm btn-primary" data-action="b7-verify-addr">✓ Verify Drop-Off Address</button>`;
      }
    } else {
      html += `<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:8px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13.5px;">
          <span>Alley</span>
          <input class="input-zine" style="width:68px;padding:5px 8px;" ${d.addressSolved ? 'disabled' : ''} value="${esc(d.blanks.alley_num)}" data-action="b7-blank" data-field="alley_num" placeholder="##" />
          <span>, Nguyen Huu Canh St.</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13.5px;">
          <input class="input-zine" style="width:92px;padding:5px 8px;" ${d.addressSolved ? 'disabled' : ''} value="${esc(d.blanks.gate_color)}" data-action="b7-blank" data-field="gate_color" placeholder="color" />
          <span>metal gate — ring the bell</span>
          <input class="input-zine" style="width:92px;padding:5px 8px;" ${d.addressSolved ? 'disabled' : ''} value="${esc(d.blanks.bell_rings)}" data-action="b7-blank" data-field="bell_rings" placeholder="how many?" />
        </div>
      </div>`;
      if (!d.addressSolved) {
        html += `<button type="button" class="btn btn-sm btn-primary" data-action="b7-verify-addr">✓ Verify Drop-Off Address</button>`;
      }
    }

    // Part B: Redline Grammar Stamp
    html += `<div class="redline-note">
      <div style="font-size:12px;font-weight:800;text-transform:uppercase;margin-bottom:4px;">
        Part B · Driver Delivery Note (${d.fixedGlitches.length} / 3 Bugs Fixed)
      </div>`;

    beat.glitches.forEach((g) => {
      const isFixed = d.fixedGlitches.includes(g.id);
      const isOpen = runtime.activeGlitchLine === g.id && !isFixed;
      html += `<div class="glitch-line">`;
      g.tokens.forEach((tok, idx) => {
        const isBug = idx === g.bugIndex;
        if (isFixed && isBug) {
          html += `<span class="word-token fixed-word">${esc(g.correctFix)}</span>`;
        } else {
          const hintCls = (!isFixed && isBug && lensCfg.underlineBugs) ? 'bug-hint' : '';
          html += `<span class="word-token ${hintCls}" data-action="b7-token" data-gid="${g.id}" data-idx="${idx}">${esc(tok)}</span>`;
        }
      });
      if (isFixed) {
        html += `<span class="stamp-badge">FIXED!</span><div style="font-size:11.5px;color:var(--accent-teal);margin-top:2px;">💡 ${esc(g.ruleTip)}</div>`;
      } else if (isOpen) {
        const opts = STATE.lens === 'a1' ? g.a1Options : g.a2Options;
        html += `<div class="fix-popover">
          <span style="font-size:12px;font-weight:700;">Stamp fix for “${esc(g.bugWord)}”:</span>
          ${opts.map((o) => `<button type="button" class="btn btn-sm btn-amber" data-action="b7-fix" data-gid="${g.id}" data-val="${esc(o)}">${esc(o)}</button>`).join('')}
        </div>`;
      }
      html += `</div>`;
    });

    html += `</div>
      <div style="margin-top:12px;">
        <button type="button" class="btn btn-grab btn-block" ${readyToBook ? '' : 'disabled'} data-action="b7-book">
          ${isBeatComplete(7) ? '✓ GrabExpress Dispatched! Go to Victory Finale →' : '🛵 BOOK GRABEXPRESS (BEFORE 11:30 AM) →'}
        </button>
      </div>
    </div></div>`;

    return html;
  }

  /* ---------------- BEAT 8: VICTORY VOICE NOTE & RECEIPT ---------------- */
  function renderBeat8(beat) {
    const lensCfg = beat.lenses[STATE.lens];
    const d = STATE.beatData[8];
    const isRec = runtime.recordingTarget === 'mom';
    const recObj = runtime.recordings['mom'];
    const allSelfChecked = beat.selfCheckWords.every((w) => d.selfChecks.includes(w.id));

    let html = `<div class="zalo-box" style="margin-bottom:14px;">
      <div class="zalo-header">
        <span>Zalo · Mom 👩</span>
        <button type="button" class="btn btn-sm" style="background:#FFFDF8;color:var(--ink-primary);padding:3px 8px;" data-action="toggle-quiet">
          ${STATE.quietMode ? '🔇 Partner Mode ON' : '🎙️ Mic Mode'}
        </button>
      </div>
      <div class="zalo-feed">
        <div class="bubble npc"><span class="bubble-sender">Mom</span>${esc(beat.momPrompt)}</div>
      </div>
      <div class="zalo-actions">`;

    if (lensCfg.speakingFrame) {
      html += `<div style="background:var(--accent-amber-soft);border:1.5px dashed var(--ink-primary);border-radius:var(--radius-sm);padding:9px 11px;font-size:13.5px;">
        <strong>Speaking Frame (A1):</strong><br>“${esc(lensCfg.speakingFrame)}”
      </div>`;
    } else {
      html += `<div style="background:var(--accent-amber-soft);border:1.5px dashed var(--ink-primary);border-radius:var(--radius-sm);padding:9px 11px;font-size:13px;">
        <strong>Open Mission Report (A2):</strong> Tell Mom what happened in 12–20s using <code>swapped</code>, <code>Opera House</code>, and <code>GrabExpress</code>.
      </div>`;
    }

    html += `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">`;
    if (STATE.quietMode) {
      html += `<button type="button" class="btn ${d.recorded ? 'btn-primary' : 'btn-zalo'}" data-action="b8-partner">
        ${d.recorded ? '✓ Spoken to Partner Confirmed' : '🗣️ Speak Report to Partner → Confirm ✓'}
      </button>`;
    } else {
      html += `<button type="button" class="btn ${isRec ? 'btn-coral' : (d.recorded ? 'btn-primary' : 'btn-zalo')}" data-action="b8-record">
        ${isRec ? `⏹ Stop Recording (${runtime.recordingSeconds}/${lensCfg.maxRecordSec}s)` : (d.recorded ? '🎙️ Re-record Voice Note ✓' : '🎙️ Record Voice Note (max 20s)')}
      </button>`;
      if (recObj) {
        html += `<button type="button" class="btn btn-sm" data-action="play-rec" data-id="mom">▶ Play Back (${recObj.sec}s)</button>`;
      }
    }
    html += `</div>`;

    if (d.recorded) {
      html += `<div style="margin-top:4px;">
        <div style="font-size:12px;font-weight:800;margin-bottom:5px;">Self-Check (Play back & tick the 3 words you said):</div>
        <div class="chip-row">
          ${beat.selfCheckWords.map((w) => {
            const on = d.selfChecks.includes(w.id);
            return `<button type="button" class="chip-toggle ${on ? 'active' : ''}" data-action="b8-check" data-id="${w.id}">${on ? '✓ ' : '○ '}${esc(w.prompt)}</button>`;
          }).join('')}
        </div>
      </div>`;
    }

    html += `<button type="button" class="btn btn-primary btn-block" ${(d.recorded && allSelfChecked && !d.voiceSent) ? '' : 'disabled'} data-action="b8-send">
      ${d.voiceSent ? '✓ Voice Note Sent to Mom!' : '📨 SEND VOICE NOTE TO MOM →'}
    </button></div></div>`;

    // Stage 2: 5-Second Confidence Check
    if (d.voiceSent) {
      html += `<div style="border:var(--border-ink);border-radius:var(--radius-md);padding:12px;background:var(--bg-card);margin-bottom:12px;">
        <strong style="font-size:14px;">Quick Check: How did today's English mission feel?</strong>
        <div class="confidence-grid">
          ${beat.confidenceOptions.map((c) => `
            <button type="button" class="conf-btn ${d.confidence === c.id ? 'active' : ''}" data-action="b8-conf" data-id="${c.id}">
              <div style="font-size:20px;">${c.emoji}</div>
              <div>${esc(c.label)}</div>
              <div style="font-size:10.5px;color:var(--ink-muted);font-weight:500;">${esc(c.desc)}</div>
            </button>
          `).join('')}
        </div>
      </div>`;
    }

    // Stage 3: Back-Cover Thermal Receipt
    if (d.voiceSent && d.confidence) {
      const confObj = beat.confidenceOptions.find((c) => c.id === d.confidence);
      const voiceLabel = STATE.quietMode ? 'Partner Verified ✓' : `Recorded (${d.recordedSec || (recObj ? recObj.sec : 12)}s) ✓`;
      html += `<div class="receipt-preview">
        <div style="text-align:center;font-weight:800;">
          <div>${esc(beat.receiptSpec.headerLine1)}</div>
          <div>${esc(beat.receiptSpec.headerLine2)}</div>
          <div style="color:var(--accent-teal);margin-top:2px;">★ STATUS: MISSION COMPLETE ★</div>
        </div>
        <hr class="receipt-divider" />
        <div>REPORTER: <strong>${esc(STATE.alias || 'An')}</strong></div>
        <div>LENS / PACE: <strong>CEFR ${STATE.lens.toUpperCase()} · ${STATE.pace.toUpperCase()}</strong></div>
        <div>ELAPSED TIME: <strong>${formatElapsed()}</strong></div>
        <hr class="receipt-divider" />
        <div>METRO ROUTE: ${esc(beat.receiptSpec.routeSummary)}</div>
        <div>AUDIO CLUES: 3 / 3 LOCKED ✓</div>
        <div>PRAGMATICS: 3 NPCs HELPED ✓</div>
        <div>GRAB FIXES: 3 / 3 STAMPED ✓</div>
        <div>VOICE REPORT: ${esc(voiceLabel)}</div>
        <div>MISSION FEEL: ${confObj.emoji} ${esc(confObj.label.toUpperCase())}</div>
        <hr class="receipt-divider" />
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;">
          <button type="button" class="btn btn-coral btn-block" data-action="b8-download">⬇ DOWNLOAD RECEIPT (.PNG)</button>
          ${recObj ? `<button type="button" class="btn btn-sm" data-action="play-rec" data-id="mom">▶ Replay Voice Note</button>` : ''}
          <button type="button" class="btn btn-sm" data-action="reset-mission">↺ Play Again</button>
        </div>
      </div>`;
    }

    return html;
  }

  /* ---------------- HTML5 CANVAS THERMAL RECEIPT GENERATOR ---------------- */
  function downloadThermalReceipt() {
    const beat = CARTRIDGE.beats[7];
    const spec = beat.receiptSpec;
    const d = STATE.beatData[8];
    const confObj = beat.confidenceOptions.find((c) => c.id === d.confidence) || { label: 'Smooth' };
    const recObj = runtime.recordings['mom'];
    const voiceLabel = STATE.quietMode ? 'Partner Verified' : `Recorded (${d.recordedSec || (recObj ? recObj.sec : 12)}s)`;

    const W = spec.canvasWidth || 720;
    const H = spec.canvasHeight || 1100;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Paper background
    ctx.fillStyle = '#F7F3E9';
    ctx.fillRect(0, 0, W, H);

    // Serrated thermal receipt body
    const margin = 48;
    const topY = 44;
    const botY = H - 44;
    ctx.fillStyle = '#FFFDF8';
    ctx.beginPath();
    ctx.moveTo(margin, topY);
    for (let x = margin; x < W - margin; x += 24) {
      ctx.lineTo(x + 12, topY - 10);
      ctx.lineTo(x + 24, topY);
    }
    ctx.lineTo(W - margin, botY);
    for (let x = W - margin; x > margin; x -= 24) {
      ctx.lineTo(x - 12, botY + 10);
      ctx.lineTo(x - 24, botY);
    }
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#1E242B';
    ctx.stroke();

    // Header badge
    ctx.fillStyle = '#E04F3E';
    ctx.fillRect(margin + 36, topY + 34, W - (margin + 36) * 2, 68);
    ctx.strokeRect(margin + 36, topY + 34, W - (margin + 36) * 2, 68);
    ctx.fillStyle = '#FFFDF8';
    ctx.font = 'bold 30px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(spec.headerLine1, W / 2, topY + 78);

    ctx.fillStyle = '#1E242B';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(spec.headerLine2, W / 2, topY + 148);

    ctx.fillStyle = '#1D7A74';
    ctx.font = 'bold 24px monospace';
    ctx.fillText('★ STATUS: MISSION COMPLETE ★', W / 2, topY + 188);

    const drawDash = (y) => {
      ctx.save();
      ctx.setLineDash([10, 8]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#1E242B';
      ctx.beginPath();
      ctx.moveTo(margin + 36, y);
      ctx.lineTo(W - margin - 36, y);
      ctx.stroke();
      ctx.restore();
    };

    drawDash(topY + 216);

    const rows = [
      ['REPORTER', STATE.alias || 'An'],
      ['CEFR LENS', `CEFR ${STATE.lens.toUpperCase()} (${STATE.pace.toUpperCase()})`],
      ['ELAPSED TIME', formatElapsed()],
      ['DATE', new Date().toLocaleDateString()],
      ['---', '---'],
      ['METRO ROUTE', 'Thao Dien -> Opera House'],
      ['STATION EXIT', 'Exit 2 (Big Orange Tent)'],
      ['AUDIO CLUES', '3 / 3 LOCKED'],
      ['PRAGMATICS', '3 STATION NPCs HELPED'],
      ['LOST-ITEM TAG', 'FILED AT OPERA HOUSE'],
      ['GRABEXPRESS', '3 / 3 BUGS FIXED'],
      ['VOICE REPORT', voiceLabel],
      ['---', '---'],
      ['MISSION FEEL', confObj.label.toUpperCase()]
    ];

    let y = topY + 266;
    rows.forEach(([k, v]) => {
      if (k === '---') {
        drawDash(y - 16);
        y += 22;
        return;
      }
      ctx.textAlign = 'left';
      ctx.fillStyle = '#5A636E';
      ctx.font = 'bold 21px monospace';
      ctx.fillText(k, margin + 40, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#1E242B';
      ctx.font = 'bold 22px monospace';
      ctx.fillText(v, W - margin - 40, y);
      y += 42;
    });

    // Stamp seal
    ctx.save();
    ctx.translate(W - 190, botY - 135);
    ctx.rotate(-0.18);
    ctx.strokeStyle = '#E04F3E';
    ctx.lineWidth = 5;
    ctx.strokeRect(-95, -34, 190, 68);
    ctx.fillStyle = '#E04F3E';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('VERIFIED ✓', 0, 10);
    ctx.restore();

    // Footer barcode stripes
    ctx.fillStyle = '#1E242B';
    for (let x = margin + 44; x < margin + 310; x += 9) {
      const w = (x % 3 === 0) ? 5 : 2;
      ctx.fillRect(x, botY - 120, w, 46);
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = '#5A636E';
    ctx.font = 'bold 17px monospace';
    ctx.fillText(spec.footerNote, W / 2, botY - 36);

    const a = document.createElement('a');
    a.download = `POPZINE-01-Receipt-${(STATE.alias || 'An').replace(/[^a-z0-9]/gi, '_')}-${STATE.lens.toUpperCase()}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  }

  /* ---------------- MAIN RENDER ---------------- */
  function render() {
    const beat = CARTRIDGE.beats[STATE.currentBeat - 1];
    const lensCfg = beat.lenses[STATE.lens];
    const app = document.getElementById('app');

    let workspaceBody = '';
    switch (beat.type) {
      case 'smudge_chat': workspaceBody = renderBeat1(beat); break;
      case 'audio_clue_lock': workspaceBody = renderBeat2(beat); break;
      case 'torn_article_sort': workspaceBody = renderBeat3(beat); break;
      case 'metro_map_exit': workspaceBody = renderBeat4(beat); break;
      case 'npc_pragmatics_speak': workspaceBody = renderBeat5(beat); break;
      case 'lost_item_form': workspaceBody = renderBeat6(beat); break;
      case 'grab_address_redline': workspaceBody = renderBeat7(beat); break;
      case 'victory_voice_receipt': workspaceBody = renderBeat8(beat); break;
    }

    const doneNow = isBeatComplete(beat.id);
    const maxUnlocked = Math.min(8, Math.max(1, ...STATE.completedBeats.map((b) => b + 1)));

    const progressSegs = CARTRIDGE.beats.map((b) => {
      const cls = b.id === beat.id ? 'active' : (isBeatComplete(b.id) ? 'done' : '');
      const canJump = b.id <= maxUnlocked;
      return `<button type="button" class="progress-seg ${cls}" ${canJump ? '' : 'disabled'} data-action="jump-beat" data-beat="${b.id}" title="Beat ${b.id}: ${esc(b.header)}"></button>`;
    }).join('');

    const imgSrc = (window.__POPZINE_INLINE_IMAGES__ && window.__POPZINE_INLINE_IMAGES__[beat.image]) || beat.image;

    app.innerHTML = `
      <header class="topbar">
        <div class="brand-group">
          <span class="brand-pill">${esc(CARTRIDGE.brand)}</span>
          <span class="beat-title-bar">${esc(beat.header)}</span>
        </div>
        <div class="topbar-meta">
          <span class="clock-pill">${esc(beat.clock)}</span>
          <span class="lens-badge">${STATE.lens.toUpperCase()}</span>
          <button type="button" class="mobile-clue-btn" data-action="open-clues">📌 Clues (${STATE.unlockedClues.length})</button>
        </div>
      </header>

      <div class="progress-strip">
        ${progressSegs}
        <span class="progress-label">${beat.id} / 8</span>
      </div>

      <main class="spread">
        <section class="zine-card scene-card">
          <div class="scene-img-wrap" data-action="zoom-img" data-src="${esc(imgSrc)}" data-alt="${esc(beat.imageAlt)}">
            <img src="${esc(imgSrc)}" alt="${esc(beat.imageAlt)}" />
            <span class="zoom-chip">🔍 Zoom</span>
          </div>
          <div class="scene-caption">${esc(beat.caption)}</div>
        </section>

        <section class="zine-card workspace-card">
          <div class="workspace-header">
            <h2 class="workspace-title">${beat.id}. ${esc(beat.header)}</h2>
            <span style="font-family:var(--font-mono);font-size:11.5px;color:var(--ink-muted);">${esc(beat.clock)}</span>
          </div>
          <div class="instruction-box">${esc(lensCfg.instruction)}</div>
          ${workspaceBody}
          ${runtime.feedback ? `<div class="feedback ${runtime.feedback.type}">${esc(runtime.feedback.text)}</div>` : ''}
          <div class="bottom-nav">
            <button type="button" class="btn btn-sm" ${beat.id === 1 ? 'disabled' : ''} data-action="prev-beat">← Back</button>
            ${beat.id < 8
              ? `<button type="button" class="btn btn-primary" ${doneNow ? '' : 'disabled'} data-action="next-beat">${doneNow ? 'NEXT BEAT →' : 'Complete task to continue'}</button>`
              : `<span style="font-size:12.5px;font-weight:700;color:var(--accent-teal);">${doneNow ? '★ Mission Complete!' : 'Finish voice report & check-in'}</span>`}
          </div>
        </section>

        <aside class="clue-pocket-desktop">
          ${renderCluePocketHTML()}
        </aside>
      </main>

      <footer class="zine-footer">
        <span>${esc(CARTRIDGE.title)} · ZERO-LMS Static Zine</span>
        <div style="display:flex;gap:8px;align-items:center;">
          <button type="button" class="btn btn-sm" data-action="open-teacher">⚙️ Teacher / Lens Switch</button>
          <button type="button" class="btn btn-sm" data-action="reset-mission">${runtime.resetConfirm ? 'Tap again to Reset!' : '↺ Reset'}</button>
        </div>
      </footer>
    `;

    // Scroll Zalo feed to bottom if present
    const zf = document.getElementById('zaloFeed');
    if (zf) zf.scrollTop = zf.scrollHeight;
  }

  /* ---------------- EVENT DELEGATION ---------------- */
  function openModal(innerHtml, extraCls = '') {
    const bd = document.getElementById('modalBackdrop');
    const box = document.getElementById('modalBox');
    box.className = `modal-box ${extraCls}`;
    box.innerHTML = innerHtml;
    bd.classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
  }

  function handleClick(e) {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action !== 'reset-mission') runtime.resetConfirm = false;

    const beat = CARTRIDGE.beats[STATE.currentBeat - 1];

    switch (action) {
      case 'close-modal': closeModal(); return;
      case 'open-clues':
        openModal(`${renderCluePocketHTML()}<div style="margin-top:12px;text-align:right;"><button class="btn btn-sm" data-action="close-modal">Close</button></div>`);
        return;
      case 'zoom-img':
        openModal(`<img src="${esc(target.dataset.src)}" alt="${esc(target.dataset.alt)}" /><div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;"><span style="font-size:12.5px;color:var(--ink-muted);">${esc(target.dataset.alt)}</span><button class="btn btn-sm" data-action="close-modal">Close</button></div>`, 'lightbox');
        return;
      case 'open-teacher':
        openModal(`
          <h3 style="margin-top:0;font-family:var(--font-display);">⚙️ Teacher Deployment & Dual-Dial Preview</h3>
          <p style="font-size:13px;color:var(--ink-muted);">In class, distribute separate QR links with <code>?lens=a1</code> or <code>?lens=a2</code> (and optional <code>&pace=express</code> for a strict 18–20 min window).</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">
            <button class="btn ${STATE.lens === 'a1' ? 'btn-primary' : ''}" data-action="switch-lens" data-lens="a1">CEFR A1 Lens</button>
            <button class="btn ${STATE.lens === 'a2' ? 'btn-primary' : ''}" data-action="switch-lens" data-lens="a2">CEFR A2 Lens</button>
            <button class="btn ${STATE.pace === 'full' ? 'btn-amber' : ''}" data-action="switch-pace" data-pace="full">Full Pace (25–30m)</button>
            <button class="btn ${STATE.pace === 'express' ? 'btn-amber' : ''}" data-action="switch-pace" data-pace="express">Express Pace (18–20m)</button>
          </div>
          <div style="text-align:right;"><button class="btn btn-sm" data-action="close-modal">Done</button></div>
        `);
        return;
      case 'switch-lens':
        STATE = defaultState(target.dataset.lens, STATE.pace);
        initBeat3Prelocks();
        saveState();
        closeModal();
        runtime.feedback = { type: 'info', text: `Switched to CEFR ${STATE.lens.toUpperCase()} Lens (fresh mission started).` };
        render();
        return;
      case 'switch-pace':
        STATE.pace = target.dataset.pace;
        saveState();
        closeModal();
        runtime.feedback = { type: 'info', text: `Switched to ${STATE.pace.toUpperCase()} pacing mode.` };
        render();
        return;
      case 'reset-mission':
        if (!runtime.resetConfirm) {
          runtime.resetConfirm = true;
          render();
          return;
        }
        stopAllAudio();
        STATE = defaultState(STATE.lens, STATE.pace);
        initBeat3Prelocks();
        runtime.resetConfirm = false;
        runtime.feedback = null;
        saveState();
        render();
        return;
      case 'prev-beat': if (STATE.currentBeat > 1) goToBeat(STATE.currentBeat - 1); return;
      case 'next-beat': if (STATE.currentBeat < 8 && isBeatComplete(STATE.currentBeat)) goToBeat(STATE.currentBeat + 1); return;
      case 'jump-beat': goToBeat(Number(target.dataset.beat)); return;
      case 'toggle-speed': runtime.speedSlow = !runtime.speedSlow; render(); return;
      case 'toggle-quiet': STATE.quietMode = !STATE.quietMode; saveState(); render(); return;
      case 'toast-gloss': runtime.feedback = { type: 'info', text: '💡 Vocab Peek: ' + target.dataset.tip }; render(); return;
      case 'play-rec': {
        const rec = runtime.recordings[target.dataset.id];
        if (rec) {
          stopAllAudio();
          const a = new Audio(rec.url);
          runtime.audioEl = a;
          a.play().catch(() => {});
        }
        return;
      }

      /* ---- BEAT 1 ---- */
      case 'b1-focus':
        runtime.activeSmudgeId = target.dataset.id;
        runtime.feedback = null;
        render();
        return;
      case 'b1-ask-a1': {
        const sObj = beat.lenses.a1.smudges.find((s) => s.id === target.dataset.smudge);
        const opt = sObj.questionOptions.find((o) => o.id === target.dataset.opt);
        if (!opt.correct) {
          runtime.feedback = { type: 'err', text: opt.feedback };
        } else {
          const d = STATE.beatData[1];
          d.chatLog.push({ role: 'user', text: opt.text });
          d.chatLog.push({ role: 'npc', text: sObj.grandpaReply });
          if (!d.solvedSmudges.includes(sObj.id)) d.solvedSmudges.push(sObj.id);
          addClue(sObj.clue);
          runtime.feedback = { type: 'ok', text: `Uncovered: ${sObj.revealedText}! Pinned to Clue Pocket.` };
          if (d.solvedSmudges.length === 3) markBeatComplete(1);
          saveState();
        }
        render();
        return;
      }
      case 'b1-ask-a2': {
        const lens = beat.lenses.a2;
        const q = lens.sharedQuestionPool.find((x) => x.id === target.dataset.qid);
        if (!q.targetSmudge) {
          runtime.feedback = { type: 'err', text: q.feedback };
        } else if (q.targetSmudge !== runtime.activeSmudgeId) {
          runtime.feedback = { type: 'err', text: 'Good English question—but it matches a different smudge! Tap that smudge first or pick the matching question.' };
        } else {
          const sObj = lens.smudges.find((s) => s.id === q.targetSmudge);
          const d = STATE.beatData[1];
          d.chatLog.push({ role: 'user', text: q.text });
          d.chatLog.push({ role: 'npc', text: sObj.grandpaReply, pendingTokenSmudge: sObj.id });
          runtime.pendingReplyTokensForSmudge = sObj.id;
          runtime.feedback = { type: 'info', text: "Now tap the exact correct fact inside Grandpa's message!" };
          saveState();
        }
        render();
        return;
      }
      case 'b1-token': {
        const sObj = beat.lenses.a2.smudges.find((s) => s.id === target.dataset.smudge);
        const tk = sObj.selectableTokens[Number(target.dataset.idx)];
        if (!tk.correct) {
          runtime.feedback = { type: 'err', text: tk.feedback };
        } else {
          const d = STATE.beatData[1];
          if (!d.solvedSmudges.includes(sObj.id)) d.solvedSmudges.push(sObj.id);
          runtime.pendingReplyTokensForSmudge = null;
          addClue(sObj.clue);
          runtime.feedback = { type: 'ok', text: `Verified & pinned: ${sObj.revealedText}!` };
          if (d.solvedSmudges.length === 3) markBeatComplete(1);
          saveState();
        }
        render();
        return;
      }

      /* ---- BEAT 2 ---- */
      case 'b2-play': {
        const lens = beat.lenses[STATE.lens];
        const clip = lens.clips.find((c) => c.id === target.dataset.id);
        const pitchMap = { clip_1: 1.15, clip_2: 0.85, clip_3: 1.05 };
        playClip(clip.id, clip.audioSrc, clip.transcript, lens.playbackRate, pitchMap[clip.id] || 1.0, () => {
          const d = STATE.beatData[2];
          if (!d.playedClips.includes(clip.id)) {
            d.playedClips.push(clip.id);
            saveState();
          }
        });
        return;
      }
      case 'b2-script': {
        const d = STATE.beatData[2];
        const id = target.dataset.id;
        if (d.openScripts.includes(id)) d.openScripts = d.openScripts.filter((x) => x !== id);
        else d.openScripts.push(id);
        saveState();
        render();
        return;
      }
      case 'b2-answer': {
        const lens = beat.lenses[STATE.lens];
        const clip = lens.clips.find((c) => c.id === target.dataset.clip);
        const opt = clip.options.find((o) => o.id === target.dataset.opt);
        const d = STATE.beatData[2];
        if (!opt.correct) {
          if (!d.playedClips.includes(clip.id)) d.playedClips.push(clip.id); // unlock script on retry in A2
          runtime.feedback = { type: 'err', text: opt.feedback };
          saveState();
        } else {
          if (!d.lockedClips.includes(clip.id)) d.lockedClips.push(clip.id);
          addClue(clip.clue);
          runtime.feedback = { type: 'ok', text: `Clue locked: ${clip.clue.value}` };
          if (d.lockedClips.length === 3) markBeatComplete(2);
          saveState();
        }
        render();
        return;
      }

      /* ---- BEAT 3 ---- */
      case 'b3-pick':
        runtime.selectedStripId = runtime.selectedStripId === target.dataset.id ? null : target.dataset.id;
        runtime.feedback = null;
        render();
        return;
      case 'b3-slot': {
        const slotNum = Number(target.dataset.slot);
        const lens = beat.lenses[STATE.lens];
        const d = STATE.beatData[3];
        if ((lens.prelockedSlotIds || []).includes(slotNum)) return;
        const allOrderCorrect = Object.values(d.slots).length === lens.strips.length && lens.strips.every((s) => d.slots[s.correctSlot] === s.id);
        if (allOrderCorrect) return;

        if (runtime.selectedStripId) {
          // Place into slot (displace existing if any)
          d.slots[slotNum] = runtime.selectedStripId;
          runtime.selectedStripId = null;
          saveState();
          render();
        } else if (d.slots[slotNum]) {
          delete d.slots[slotNum];
          saveState();
          render();
        }
        return;
      }
      case 'b3-check': {
        const lens = beat.lenses[STATE.lens];
        const d = STATE.beatData[3];
        const wrongSlots = [];
        lens.strips.forEach((st) => {
          if (d.slots[st.correctSlot] !== st.id) wrongSlots.push(st.correctSlot);
        });
        if (wrongSlots.length === 0) {
          SFX.unlock();
          if (!lens.requireBonusWordTap) {
            markBeatComplete(3);
            runtime.feedback = { type: 'ok', text: 'Perfect cohesion! Clues pinned to your Clue Pocket.' };
          } else {
            runtime.feedback = { type: 'info', text: 'Order locked! Now complete the 1-tap A2 proof check below.' };
          }
        } else {
          // Return misplaced strips back to tray so learner sees what is right
          wrongSlots.forEach((sn) => {
            if (!(lens.prelockedSlotIds || []).includes(sn)) delete d.slots[sn];
          });
          const firstWrong = String(wrongSlots[0]);
          runtime.feedback = { type: 'err', text: `Some strips were out of order and returned to the tray. Hint for Slot ${firstWrong}: ${lens.slotHints[firstWrong]}` };
        }
        saveState();
        render();
        return;
      }
      case 'b3-bonus-word': {
        const lens = beat.lenses[STATE.lens];
        const word = target.dataset.word;
        if (lens.acceptedBonusWords.includes(word)) {
          STATE.beatData[3].bonusWordSolved = true;
          STATE.beatData[3].bonusWordPicked = word;
          markBeatComplete(3);
          runtime.feedback = { type: 'ok', text: `Spot on! “${word.toUpperCase()}” proves Ben Thanh Market is NOT Leo's stop!` };
        } else {
          runtime.feedback = { type: 'err', text: `Not “${word}”—look for the contrast connector (“However”) or time/place warning (“BEFORE”)!` };
        }
        saveState();
        render();
        return;
      }

      /* ---- BEAT 4 ---- */
      case 'b4-select':
        runtime.selectedStationId = target.dataset.id;
        runtime.feedback = null;
        render();
        return;
      case 'b4-slash': {
        const d = STATE.beatData[4];
        const sid = runtime.selectedStationId;
        if (!sid) return;
        if (d.slashedStops.includes(sid)) d.slashedStops = d.slashedStops.filter((x) => x !== sid);
        else d.slashedStops.push(sid);
        saveState();
        render();
        return;
      }
      case 'b4-pin': {
        const d = STATE.beatData[4];
        const st = beat.stationsWestToEast.find((s) => s.id === runtime.selectedStationId);
        if (!st) return;
        if (st.isTarget) {
          d.pinnedStop = st.id;
          d.slashedStops = d.slashedStops.filter((x) => x !== st.id);
          SFX.unlock();
          runtime.feedback = { type: 'ok', text: st.rightFeedback };
          saveState();
        } else {
          if (!st.isStart && !d.slashedStops.includes(st.id)) d.slashedStops.push(st.id);
          runtime.feedback = { type: 'err', text: st.wrongFeedback };
          saveState();
        }
        render();
        return;
      }
      case 'b4-exit': {
        const lens = beat.lenses[STATE.lens];
        const ex = lens.exits.find((x) => x.id === target.dataset.id);
        if (!ex.correct) {
          runtime.feedback = { type: 'err', text: ex.feedback };
        } else {
          STATE.beatData[4].selectedExit = ex.id;
          markBeatComplete(4);
          runtime.feedback = { type: 'ok', text: ex.feedback };
          saveState();
        }
        render();
        return;
      }

      /* ---- BEAT 5 ---- */
      case 'b5-pick':
        runtime.selectedReplyId = runtime.selectedReplyId === target.dataset.id ? null : target.dataset.id;
        runtime.feedback = null;
        render();
        return;
      case 'b5-trash': {
        const lens = beat.lenses.a2;
        if (!runtime.selectedReplyId) {
          runtime.feedback = { type: 'info', text: 'Select the rude/too-blunt reply card below first, then tap this bin.' };
        } else if (runtime.selectedReplyId === 'rep_blunt') {
          STATE.beatData[5].trapRejected = true;
          runtime.selectedReplyId = null;
          SFX.stamp();
          runtime.feedback = { type: 'ok', text: lens.bluntTrap.trashedFeedback };
          saveState();
        } else {
          runtime.feedback = { type: 'err', text: 'Keep that line—it is polite and natural for one of the 3 people!' };
        }
        render();
        return;
      }
      case 'b5-assign': {
        if (!runtime.selectedReplyId) {
          runtime.feedback = { type: 'info', text: 'Tap one of the reply cards in the bank below first!' };
          render();
          return;
        }
        const npc = beat.npcs.find((n) => n.id === target.dataset.npc);
        if (runtime.selectedReplyId === 'rep_blunt') {
          runtime.feedback = { type: 'err', text: beat.lenses.a2.bluntTrap.wrongAssignFeedback };
        } else if (runtime.selectedReplyId === npc.correctReplyId) {
          STATE.beatData[5].matched[npc.id] = runtime.selectedReplyId;
          runtime.selectedReplyId = null;
          SFX.unlock();
          runtime.feedback = { type: 'ok', text: `Matched ${npc.name} (${npc.registerCue})!` };
          saveState();
        } else {
          runtime.feedback = { type: 'err', text: `Not quite right for ${npc.name} (${npc.registerCue})—check who needs formal, casual, or an apology!` };
        }
        render();
        return;
      }
      case 'b5-model': {
        const npc = beat.npcs.find((n) => n.id === target.dataset.npc);
        const lens = beat.lenses[STATE.lens];
        const rep = lens.replies.find((r) => r.id === npc.correctReplyId);
        playClip('model_' + npc.id, rep.modelAudio, rep.text, lens.playbackRate, 1.05);
        return;
      }
      case 'b5-partner': {
        const d = STATE.beatData[5];
        const id = target.dataset.npc;
        if (!d.recordedIds.includes(id)) d.recordedIds.push(id);
        SFX.unlock();
        checkBeat5Done(beat);
        saveState();
        render();
        return;
      }
      case 'b5-record': {
        const id = target.dataset.npc;
        toggleRecord(id, beat.speakingRules.maxRecordSec, () => {
          const d = STATE.beatData[5];
          if (!d.recordedIds.includes(id)) d.recordedIds.push(id);
          checkBeat5Done(beat);
          saveState();
        });
        return;
      }

      /* ---- BEAT 6 ---- */
      case 'b6-found': {
        const d = STATE.beatData[6];
        const id = target.dataset.id;
        if (d.foundItems.includes(id)) d.foundItems = d.foundItems.filter((x) => x !== id);
        else if (d.foundItems.length < 2) d.foundItems.push(id);
        else { d.foundItems.shift(); d.foundItems.push(id); }
        saveState();
        render();
        return;
      }
      case 'b6-blank': {
        STATE.beatData[6].blanks[target.dataset.bid] = target.dataset.val;
        saveState();
        render();
        return;
      }
      case 'b6-submit': {
        const d = STATE.beatData[6];
        const spec = beat.formSpec;
        const lens = beat.lenses[STATE.lens];
        const okFound = d.foundItems.includes('blue_pouch') && d.foundItems.includes('robot_keychain') && d.foundItems.length === 2;
        if (!okFound) { runtime.feedback = { type: 'err', text: 'Check Field 2: Which 2 items did An find inside Leo\'s bag?' }; render(); return; }
        if (d.missingItem !== 'order_404') { runtime.feedback = { type: 'err', text: 'Check Field 3: What is An\'s missing item?' }; render(); return; }
        if (d.place !== spec.correctPlace || d.time !== spec.correctTime) { runtime.feedback = { type: 'err', text: 'Check Field 4: Check your Clue Pocket for the swap station and time (10:15 AM)!' }; render(); return; }

        if (lens.noteMode === 'tap_blanks') {
          const allBlanksOk = lens.blanks.every((b) => d.blanks[b.id] === b.correct);
          if (!allBlanksOk) {
            runtime.feedback = { type: 'err', text: 'Check Field 5: Make sure all 3 blanks make sense (swapped / pouch / call)!' };
            render();
            return;
          }
        } else {
          const checks = evaluateA2Note(d.noteText, lens.validation);
          d.attempts += 1;
          const passed = checks.enoughWords && checks.enoughTargets && checks.hasPast;
          if (!passed && d.attempts < lens.validation.allowOverrideAfterAttempts) {
            runtime.feedback = { type: 'err', text: lens.validation.softHint };
            saveState();
            render();
            return;
          }
        }

        d.submitted = true;
        SFX.intercom();
        markBeatComplete(6);
        runtime.feedback = { type: 'ok', text: beat.submitSuccessToast };
        saveState();
        render();
        return;
      }

      /* ---- BEAT 7 ---- */
      case 'b7-peek':
        STATE.beatData[7].peekedZalo = true;
        saveState();
        openModal(`
          <h3 style="margin-top:0;color:var(--accent-zalo);font-family:var(--font-display);">Zalo History · Ông Nội</h3>
          <ul style="font-size:14px;line-height:1.8;">${beat.peekZaloSummary.map((s) => `<li><strong>${esc(s)}</strong></li>`).join('')}</ul>
          <div style="text-align:right;"><button class="btn btn-sm" data-action="close-modal">Back to GrabExpress</button></div>
        `);
        return;
      case 'b7-tile': {
        const d = STATE.beatData[7];
        const arr = target.dataset.group === 'street' ? d.streetTiles : d.gateTiles;
        const val = target.dataset.val;
        const idx = arr.indexOf(val);
        if (idx >= 0) arr.splice(idx, 1);
        else if (arr.length < 2) arr.push(val);
        saveState();
        render();
        return;
      }
      case 'b7-verify-addr': {
        const d = STATE.beatData[7];
        const lens = beat.lenses[STATE.lens];
        let ok = false;
        if (lens.addressMode === 'tile_assembly') {
          const t = lens.addressTiles;
          const sOk = d.streetTiles.length === 2 && t.streetCorrect.every((x) => d.streetTiles.includes(x));
          const gOk = d.gateTiles.length === 2 && t.gateCorrect.every((x) => d.gateTiles.includes(x));
          ok = sOk && gOk;
        } else {
          ok = lens.blanks.every((b) => b.accepted.includes((d.blanks[b.id] || '').trim().toLowerCase()));
        }
        if (ok) {
          d.addressSolved = true;
          SFX.unlock();
          runtime.feedback = { type: 'ok', text: 'Drop-off address verified! Now stamp all 3 grammar bugs in Part B.' };
          saveState();
        } else {
          runtime.feedback = { type: 'err', text: 'Double-check Grandpa\'s alley number (42), gate color (Blue), and bell rings (twice)—tap 👀 Peek Zalo Chat if needed!' };
        }
        render();
        return;
      }
      case 'b7-token': {
        const d = STATE.beatData[7];
        const g = beat.glitches.find((x) => x.id === target.dataset.gid);
        if (d.fixedGlitches.includes(g.id)) return;
        const idx = Number(target.dataset.idx);
        if (idx === g.bugIndex) {
          runtime.activeGlitchLine = g.id;
          runtime.feedback = null;
          render();
        } else {
          target.classList.add('wobble');
          setTimeout(() => target.classList.remove('wobble'), 320);
          runtime.feedback = { type: 'info', text: beat.lenses.a2.cleanWordFeedback };
          render();
        }
        return;
      }
      case 'b7-fix': {
        const d = STATE.beatData[7];
        const g = beat.glitches.find((x) => x.id === target.dataset.gid);
        if (target.dataset.val === g.correctFix) {
          if (!d.fixedGlitches.includes(g.id)) d.fixedGlitches.push(g.id);
          runtime.activeGlitchLine = null;
          SFX.stamp();
          runtime.feedback = { type: 'ok', text: `FIXED! ${g.ruleTip}` };
          saveState();
        } else {
          runtime.feedback = { type: 'err', text: `Not “${target.dataset.val}”—try another fix! (${g.ruleTip})` };
        }
        render();
        return;
      }
      case 'b7-book':
        markBeatComplete(7);
        SFX.unlock();
        goToBeat(8);
        return;

      /* ---- BEAT 8 ---- */
      case 'b8-partner':
        STATE.beatData[8].recorded = true;
        STATE.beatData[8].recordedSec = 14;
        SFX.unlock();
        saveState();
        render();
        return;
      case 'b8-record':
        toggleRecord('mom', beat.lenses[STATE.lens].maxRecordSec, (dur) => {
          STATE.beatData[8].recorded = true;
          STATE.beatData[8].recordedSec = dur;
          saveState();
        });
        return;
      case 'b8-check': {
        const d = STATE.beatData[8];
        const id = target.dataset.id;
        if (d.selfChecks.includes(id)) d.selfChecks = d.selfChecks.filter((x) => x !== id);
        else d.selfChecks.push(id);
        saveState();
        render();
        return;
      }
      case 'b8-send':
        STATE.beatData[8].voiceSent = true;
        SFX.unlock();
        runtime.feedback = { type: 'ok', text: 'Voice note sent! Tap how today\'s mission felt below to print your receipt.' };
        saveState();
        render();
        return;
      case 'b8-conf':
        STATE.beatData[8].confidence = target.dataset.id;
        markBeatComplete(8);
        SFX.intercom();
        runtime.feedback = { type: 'ok', text: 'Mission Complete! Your collectible Back-Cover Thermal Receipt is ready to download.' };
        saveState();
        render();
        return;
      case 'b8-download':
        downloadThermalReceipt();
        return;
    }
  }

  function checkBeat5Done(beat) {
    const d = STATE.beatData[5];
    const req = STATE.pace === 'express' ? beat.speakingRules.requiredRecordingsExpress : beat.speakingRules.requiredRecordingsFull;
    if (d.recordedIds.length >= req) {
      markBeatComplete(5);
      runtime.feedback = { type: 'ok', text: 'Awesome pragmatics & speaking! Khanh spotted Leo heading toward Lost & Found!' };
    }
  }

  function handleInput(e) {
    const t = e.target;
    const action = t.dataset && t.dataset.action;
    if (!action) return;

    if (action === 'b6-alias') {
      STATE.alias = t.value;
      saveState();
    } else if (action === 'b6-missing') {
      STATE.beatData[6].missingItem = t.value;
      saveState();
    } else if (action === 'b6-place') {
      STATE.beatData[6].place = t.value;
      saveState();
    } else if (action === 'b6-time') {
      STATE.beatData[6].time = t.value;
      saveState();
    } else if (action === 'b6-note') {
      STATE.beatData[6].noteText = t.value;
      saveState();
      // Live update status pills without losing cursor focus
      const beat = CARTRIDGE.beats[5];
      const checks = evaluateA2Note(t.value, beat.lenses.a2.validation);
      const pills = t.parentElement.querySelectorAll('.status-pill');
      if (pills.length === 3) {
        pills[0].className = `status-pill ${checks.enoughTargets ? 'pass' : ''}`;
        pills[0].textContent = `${checks.enoughTargets ? '✓' : '○'} 2+ Story Words`;
        pills[1].className = `status-pill ${checks.hasPast ? 'pass' : ''}`;
        pills[1].textContent = `${checks.hasPast ? '✓' : '○'} Past Simple Verb`;
        pills[2].className = `status-pill ${checks.enoughWords ? 'pass' : ''}`;
        pills[2].textContent = `${checks.enoughWords ? '✓' : '○'} Complete Sentence (6+ words)`;
      }
    } else if (action === 'b7-blank') {
      STATE.beatData[7].blanks[t.dataset.field] = t.value;
      saveState();
    }
  }

  /* ---------------- BOOTSTRAP ---------------- */
  async function boot() {
    if (window.__POPZINE_INLINE_CARTRIDGE__) {
      CARTRIDGE = window.__POPZINE_INLINE_CARTRIDGE__;
    } else {
      const res = await fetch('cartridge-404.json');
      CARTRIDGE = await res.json();
    }
    loadState();
    document.addEventListener('click', handleClick);
    document.addEventListener('input', handleInput);
    document.addEventListener('change', handleInput);
    document.getElementById('modalBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modalBackdrop') closeModal();
    });
    render();
  }

  boot();
})();
