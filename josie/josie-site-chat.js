/*
 * Josie on kinexentry.com: replaces the "Enter an event here" bubble (chat.js?v=20261008c).
 *
 * A port of chat.js, not a rewrite. The whole entry flow below (event number → contestant ID → cards and event
 * tiles → horse → partner → days → placement → buddy → read-back with every warning → confirm) is the same
 * code calling the SAME routes on the SAME API with the SAME 20-minute single-event pass:
 *   POST /v1/chat/rodeos (a name or a typo) · POST /v1/chat/event · POST /v1/chat/identify (returns the pass)
 *   POST /v1/chat/lookup (Bearer pass) · POST /v1/entries/preview (Bearer pass) · POST /v1/entries (Bearer pass)
 * What's new: Josie's face and lines, a start menu ("Enter an event" / "Get help" / "Rule book question", the last only
 * once an association is known), seasonal hat, and voice that is OFF by default with tap-to-hear on every line.
 *
 * Config (optional, set before this file loads):
 *   window.JOSIE_SITE = {
 *     api:       'https://api.kinexentry.com',  // default: same rule as chat.js (localhost → http://localhost:8787)
 *     assetBase: '/josie/',                    // where poses/, audio/ live
 *     chatUrl:   null,                         // '/api/help/chat' once the help endpoint is live; null = scripted FAQ
 *     ttsUrl:    null,                         // '/api/help/tts' once live; null = only pre-rendered clips can be heard
 *     rulesUrl:  null,                         // api + '/v1/help/rules'; null = no "Rule book question" option
 *     hat:       'auto'                        // 'auto' | 'felt' | 'straw'
 *   }
 * Needs josie-hat-season.js first (seasonal hat). If window.KINEX_HELPER_CONFIG (widget/kinexentry-helper.config.js)
 * is loaded, "Get help" uses its scripted answers until chatUrl is set.
 * Pronunciation: spoken text goes through forTts() ("Kinex" → "Kuh-nex", KUH-nex). Display text never changes.
 */
(function () {
  var CFG = window.JOSIE_SITE || {};
  var API = CFG.api || (/^(localhost|127.0.0.1)$/.test(location.hostname) ? "http://localhost:8787" : "https://api.kinexentry.com");
  var BASE = CFG.assetBase || "/josie/";
  var CLIP_V = "20261031"; // bump when the pre-made clips are re-rendered, so browsers fetch the new voice
  var HELP = window.KINEX_HELPER_CONFIG || null;
  var open = document.getElementById("kchat-open");
  var panel = document.getElementById("kchat-panel");
  var closeBtn = document.getElementById("kchat-close");
  var log = document.getElementById("kchat-log");
  var form = document.getElementById("kchat-form");
  var input = document.getElementById("kchat-input");
  var voiceBtn = document.getElementById("kchat-voice");
  var menuBtn = document.getElementById("kchat-menu");
  var face = document.getElementById("kchat-face");
  if (!open || !panel || !log || !form || !input) return;

  var S = {};          // everything known about this entry (same object as chat.js)
  var onText = null;   // what the next typed reply means
  var started = false;
  var sessionId = "js-" + Math.random().toString(36).slice(2, 10);
  var helpHistory = [];

  // ── Josie: hat, face, poses ──
  var hat = (typeof resolveJosieHat === "function") ? resolveJosieHat(window.JOSIE_HAT_OVERRIDE || CFG.hat || "auto") : (CFG.hat === "straw" ? "straw" : "felt");
  function pose(name) { return BASE + "poses/" + hat + "/" + name + ".png"; }
  var avatar = BASE + "poses/" + hat + "/avatar_96.png";
  document.querySelectorAll("[data-josie-avatar]").forEach(function (img) { img.src = avatar; });
  panel.setAttribute("data-hat", hat);
  var holdTimer = null;
  function setPose(name) { if (face) face.src = pose(name); }
  // Both mouth frames are fetched up front so a swap never waits on the network (felt and straw each have their own).
  ["talking", "talk_closed"].forEach(function (n) { var i = new Image(); i.src = pose(n); });
  // A pose for after she finishes speaking. While audio plays the mouth owns the face; the pose waits for the end.
  function hold(name, ms) {
    clearTimeout(holdTimer);
    if (mouth.on) { mouth.after = name; return; }
    setPose(name); if (name !== "idle") holdTimer = setTimeout(function () { setPose("idle"); }, ms || 2200);
  }

  // ── lip sync: the mouth follows the audio that is actually playing ──
  // The clip's own sound is decoded and cut into 25 ms steps. A step is "open" when it is louder than the silence
  // floor and at or above the loudness around it (that gives the syllable flap); pauses fall below the floor and
  // close the mouth. Each animation frame reads audio.currentTime, so the mouth is shut whenever the audio is
  // paused, buffering, ended or not started. Nothing is timed from the text or a guessed duration.
  var MOUTH_STEP = 0.025;
  var mouth = { on: false, el: null, open: null, raf: 0, after: null, shown: null };
  function mouthSteps(buf) {
    var ch = buf.getChannelData(0), sr = buf.sampleRate, h = Math.max(1, Math.round(sr * MOUTH_STEP)), n = Math.floor(ch.length / h);
    var db = new Array(n), i, k;
    for (k = 0; k < n; k++) { var sum = 0; for (i = k * h; i < (k + 1) * h; i++) sum += ch[i] * ch[i]; db[k] = 10 * Math.log10(sum / h + 1e-10); }
    var sorted = db.slice().sort(function (a, b) { return a - b; });
    var floor = Math.max((sorted[Math.floor(n * 0.95)] || -50) - 30, -50);
    var out = new Uint8Array(n);
    for (k = 0; k < n; k++) {
      var lo = Math.max(0, k - 4), hi = Math.min(n, k + 5), avg = 0;
      for (i = lo; i < hi; i++) avg += db[i];
      avg /= (hi - lo);
      out[k] = db[k] > floor && db[k] >= avg ? 1 : 0;
    }
    var o = out.slice(0);
    for (k = 1; k < n - 1; k++) if (out[k - 1] === out[k + 1] && out[k] !== out[k - 1]) o[k] = out[k - 1];
    return o;
  }
  function decodeMouth(bytes) {
    var AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AC || !bytes) return Promise.resolve(null);
    return new Promise(function (res) {
      try {
        var ctx = new AC(1, 1, 22050);
        var p = ctx.decodeAudioData(bytes.slice(0), function (b) { res(mouthSteps(b)); }, function () { res(null); });
        if (p && p.catch) p.catch(function () { res(null); });
      } catch (e) { res(null); }
    });
  }
  function mouthShape(name) { if (mouth.shown !== name) { mouth.shown = name; setPose(name); } }
  function mouthFrame() {
    mouth.raf = 0;
    if (!mouth.on || !mouth.el) return;
    var a = mouth.el, live = !a.paused && !a.ended && a.readyState >= 3, open = false;
    if (live) {
      if (mouth.reduce) open = true;                       // reduced motion: one still "talking" face, no flap
      else if (mouth.open) open = mouth.open[Math.floor(a.currentTime / MOUTH_STEP)] === 1;
      else if (mouth.open === null) open = Math.floor(a.currentTime / 0.14) % 2 === 0; // could not be decoded: flap only while it plays
      // undefined: still decoding (a few hundred ms at most), so the mouth stays shut rather than guess
    }
    mouthShape(open ? "talking" : "talk_closed");
    mouth.raf = requestAnimationFrame(mouthFrame);
  }
  function mouthStart(a, steps) {
    mouth.on = true; mouth.el = a; mouth.open = steps; mouth.shown = null; mouth.after = null;
    mouth.reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    clearTimeout(holdTimer);
    if (!mouth.raf) mouth.raf = requestAnimationFrame(mouthFrame);
  }
  function stopFlap(end) {
    var after = mouth.after;
    mouth.on = false; mouth.el = null; mouth.open = null; mouth.after = null; mouth.shown = null;
    if (mouth.raf) { cancelAnimationFrame(mouth.raf); mouth.raf = 0; }
    var name = end || after || "idle";
    setPose(name); clearTimeout(holdTimer);
    if (name !== "idle") holdTimer = setTimeout(function () { setPose("idle"); }, 2200);
  }

  // ── voice: off by default, tap 🔊 on any line to hear it; header toggle reads new lines aloud ──
  var VOICE_KEY = "josie-site-voice";
  var voiceOn = false; try { voiceOn = localStorage.getItem(VOICE_KEY) === "1"; } catch (e) {}
  var audio = null, audioUrl = null;
  function renderVoice() {
    if (!voiceBtn) return;
    voiceBtn.textContent = voiceOn ? "🔊" : "🔇";
    voiceBtn.setAttribute("aria-pressed", voiceOn ? "true" : "false");
    voiceBtn.setAttribute("aria-label", voiceOn ? "Josie reads new messages aloud. Tap to mute" : "Voice is off. Tap to have Josie read new messages aloud");
    voiceBtn.title = voiceOn ? "Voice on" : "Voice off";
  }
  function forTts(t) {   // keep in sync with server/pronunciation.ts
    var digs = function (n) { return n.split("").join(" "); };
    var speakPhone = function (area, mid, last, prefix1) { return (prefix1 ? "1, " : "") + digs(area) + ", " + digs(mid) + ", " + digs(last); };
    return t.replace(/\bkinex\s*entry\.com\b/gi, "Kuh-nex Entry dot com").replace(/\bkinex(?=entry\b)/gi, "Kuh-nex ").replace(/\bkinex\b/gi, "Kuh-nex")
      .replace(/\b(ACRA|PRCA|IPRA|PBR|WPRA|NHSRA|NIRA|CPRA|NFR)\b/gi, function (m) { return m.toUpperCase().split("").join(". ") + "."; })   // A. C. R. A., letter by letter
      .replace(/(?:\+?1[\s\-.]*)?(?:\((\d{3})\)|\b(\d{3}))[\s\-.\n]*(\d{3})[\s\-.\n]*(\d{4})\b/g, function (m, aParen, aBare, mid, last) {
        return speakPhone(aParen || aBare, mid, last, /^\+?1/.test(m));
      })
      .replace(/\b(\d{10})\b/g, function (_m, ten) { return speakPhone(ten.slice(0, 3), ten.slice(3, 6), ten.slice(6), false); });
  }
  // Lines read aloud on their own (voice on) wait their turn instead of cutting off the line that is playing.
  // A tap on 🔊, closing the panel, the menu or muting stops everything and clears the queue.
  var readQueue = [], reading = false;
  function stopAudio(keepQueue) { if (!keepQueue) { readQueue = []; reading = false; } if (audio) { audio.onended = audio.onerror = null; audio.pause(); audio = null; } if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; } if (mouth.on) stopFlap(); log.querySelectorAll(".kchat-hear.playing").forEach(function (b) { b.classList.remove("playing"); }); }
  function readNext() { stopAudio(true); var d = readQueue.shift(); if (d) play(d, d.querySelector(".kchat-hear"), true); else reading = false; }
  function readAloud(d) { if (reading) { readQueue.push(d); return; } reading = true; play(d, d.querySelector(".kchat-hear"), true); }
  function speakText(el) { var c = el.cloneNode(true); c.querySelectorAll(".kchat-hear, .kchat-cites").forEach(function (x) { x.remove(); }); return c.textContent.replace(/\s*\([A-Z]{2,6} Rule Book \d{4}, .*?p\. \d+\)/g, "").replace(/[✕⚠•]/g, "").replace(/\s+/g, " ").trim(); }
  // Only the newest request may start audio: an answer fetched a moment ago must not start on top of the line now playing.
  var playGen = 0;
  function play(el, btn, queued) {
    stopAudio(!!queued);
    var gen = ++playGen;
    var clip = el.getAttribute("data-clip");
    var go = function (src, bytes) {
      if (gen !== playGen) { if (src && src.indexOf("blob:") === 0) URL.revokeObjectURL(src); return Promise.resolve(); }
      var after = mouth.after;
      stopAudio(!!queued); mouth.after = after;
      if (src.indexOf("blob:") === 0) audioUrl = src;   // owned from here on, so stopAudio() can't revoke it before it plays
      var a = audio = new Audio(src); if (btn) btn.classList.add("playing");
      // The mouth is shut until the decoded sound says otherwise; it is driven by a.currentTime, frame by frame.
      mouthStart(a, undefined); mouth.after = after;
      var steps = bytes ? decodeMouth(bytes) : fetch(src).then(function (r) { return r.ok ? r.arrayBuffer() : null; }).then(decodeMouth).catch(function () { return null; });
      steps.then(function (st) { if (audio === a && mouth.el === a) mouth.open = st || null; });
      var done = function () { if (audio !== a) return; if (queued) readNext(); else stopAudio(); };
      a.onended = a.onerror = done;
      return a.play().catch(done);
    };
    if (clip) return go(BASE + clip + "?v=" + CLIP_V);
    if (!CFG.ttsUrl) { if (queued) readNext(); return Promise.resolve(); }
    return fetch(CFG.ttsUrl, { method: "POST", headers: { "content-type": "application/json" }, credentials: "include", body: JSON.stringify({ sessionId: sessionId, text: forTts(speakText(el)) }) })
      .then(function (r) { if (!r.ok) throw new Error("tts " + r.status); return r.arrayBuffer(); })
      .then(function (ab) { if (gen !== playGen) return; return go(URL.createObjectURL(new Blob([ab], { type: "audio/mpeg" })), ab); })
      .catch(function () { if (gen !== playGen) return; if (queued) readNext(); else stopAudio(); });
  }
  function addHear(d) {
    if (!d.getAttribute("data-clip") && !CFG.ttsUrl) return;
    var b = document.createElement("button"); b.type = "button"; b.className = "kchat-hear"; b.textContent = "🔊";
    b.setAttribute("aria-label", "Hear Josie say this"); b.title = "Hear it";
    b.addEventListener("click", function () { if (b.classList.contains("playing")) { stopAudio(); return; } play(d, b); });
    d.appendChild(b);
  }

  // ── drawing (chat.js + Josie's avatar on her lines) ──
  function row(d) { var r = document.createElement("div"); r.className = "kchat-row bot"; var a = document.createElement("img"); a.className = "kchat-av"; a.src = avatar; a.alt = ""; r.appendChild(a); r.appendChild(d); log.appendChild(r); return r; }
  function say(text, extra, opts) {
    var d = document.createElement("div"); d.className = "kchat-msg bot"; d.textContent = text;
    (extra || []).forEach(function (x) { var s = document.createElement("span"); s.className = x.tone; s.textContent = x.text; d.appendChild(s); });
    if (opts && opts.clip) d.setAttribute("data-clip", opts.clip);
    row(d); addHear(d); scrollDown();
    // Her mouth moves only to sound that is playing. A line shown without voice gets her pose, mouth closed.
    hold((opts && opts.pose) || "idle");
    if (voiceOn && !(opts && opts.quiet)) readAloud(d);
    return d;
  }
  function echo(text) { var d = document.createElement("div"); d.className = "kchat-msg user"; d.textContent = text; log.appendChild(d); scrollDown(); }
  function chips(items) {
    var row = document.createElement("div"); row.className = "kchat-chips";
    items.forEach(function (it) {
      var b = document.createElement("button"); b.type = "button"; b.className = "kchat-chip"; b.textContent = it.label;
      b.addEventListener("click", function () { if (row.dataset.done) return; it.onPick(b, row); });
      row.appendChild(b);
    });
    log.appendChild(row); scrollDown(); return row;
  }
  function tiles(items) {
    items.forEach(function (it) {
      var b = document.createElement("button"); b.type = "button"; b.className = "kchat-tile"; b.textContent = it.label;
      b.addEventListener("click", function () { if (b.disabled) return; lockTiles(); it.onPick(); });
      log.appendChild(b);
    });
    scrollDown();
  }
  function lockTiles() { log.querySelectorAll(".kchat-tile").forEach(function (t) { t.disabled = true; }); }
  function finish(row) { row.dataset.done = "1"; row.querySelectorAll("button").forEach(function (b) { b.disabled = true; }); }
  function finishAll() { log.querySelectorAll(".kchat-chips:not([data-done])").forEach(finish); lockTiles(); }
  function scrollDown() { log.scrollTop = log.scrollHeight; }
  // On a phone the panel is the whole screen. When the keyboard opens, the visual viewport shrinks; size the panel
  // to it so the header, the messages and the text field all stay on screen (unchanged from chat.js).
  var vv = window.visualViewport;
  var pageY = 0;
  function fitPanel() {
    if (panel.hidden) return;
    if (window.innerWidth > 640 || !vv) { panel.style.height = ""; panel.style.top = ""; return; }
    panel.style.height = Math.round(vv.height) + "px";
    panel.style.top = Math.round(vv.offsetTop) + "px";
    scrollDown();
  }
  if (vv) { vv.addEventListener("resize", fitPanel); vv.addEventListener("scroll", fitPanel); }
  window.addEventListener("resize", fitPanel);
  function expectText(placeholder, fn) { onText = fn; input.placeholder = placeholder; input.disabled = false; if (window.innerWidth > 640) input.focus(); }
  function noText() { onText = null; input.placeholder = "Tap an option above"; }
  function thinking() { var d = document.createElement("div"); d.className = "kchat-msg bot kchat-typing"; d.innerHTML = "<i></i><i></i><i></i>"; d.setAttribute("aria-label", "Josie is typing"); var r = row(d); scrollDown(); if (!mouth.on) { clearTimeout(holdTimer); setPose("thinking"); } return { remove: function () { r.remove(); if (!mouth.on) setPose("idle"); } }; }

  // ── words (unchanged) ──
  var usd = function (c) { return "$" + (c / 100).toFixed(2).replace(/\.00$/, ""); };
  function dayWord(iso, tz) { try { return new Date(iso).toLocaleString("en-US", { timeZone: tz || "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return iso; } }
  function dates(a, b) {
    var f = function (s) { var d = new Date(s + "T12:00:00"); return d.toLocaleString("en-US", { month: "short", day: "numeric" }); };
    return a === b ? f(a) : f(a) + " – " + f(b);
  }
  function perfName(p) { return p.name + (p.isSlack && !/slack/i.test(p.name) ? " (slack)" : "") + " · " + dayWord(p.startsAt, S.rodeo && S.rodeo.timezone); }

  // ── the API (unchanged: same routes, same Bearer pass) ──
  function call(path, body, pass) {
    return fetch(API + path, { method: body ? "POST" : "GET", headers: Object.assign({ "content-type": "application/json" }, pass ? { authorization: "Bearer " + pass } : {}), body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b }; }); })
      .catch(function () { return { ok: false, status: 0, body: { message: "I can't reach Kinex Entry right now. Check your signal and try again, or enter in the app." } }; });
  }
  function trouble(b, fallback) { return (b && (b.message || (b.rejections && b.rejections[0] && b.rejections[0].message))) || fallback; }
  function passGone(r) { return r.status === 401 || r.status === 403; }
  // Server-sent events reader for /api/help/chat and /api/rules/ask (API_CONTRACT.md).
  function stream(url, body, pass, onDelta) {
    return fetch(url, { method: "POST", credentials: "include", headers: Object.assign({ "content-type": "application/json" }, pass ? { authorization: "Bearer " + pass } : {}), body: JSON.stringify(body) }).then(function (r) {
      if (!r.ok || !r.body) return r.json().catch(function () { return {}; }).then(function (b) { return { error: true, status: r.status, body: b }; });
      var rd = r.body.getReader(), dec = new TextDecoder(), buf = "", fin = {};
      function pump() {
        return rd.read().then(function (x) {
          if (x.done) return fin;
          buf += dec.decode(x.value, { stream: true });
          var lines = buf.split("\n"); buf = lines.pop();
          lines.forEach(function (l) { if (l.indexOf("data:") !== 0) return; try { var j = JSON.parse(l.slice(5)); if (j.delta) onDelta(j.delta); if (j.done) fin = j; } catch (e) {} });
          return pump();
        });
      }
      return pump();
    });
  }

  // ── Josie's menu ──
  // The rule book Josie answers from: the one the contestant picked, else this event's association when its book is
  // loaded. One association at a time, never stacked (RULEBOOK_KNOWLEDGE.md).
  var books = null;
  function loadBooks() {
    if (books) return Promise.resolve(books);
    return fetch(CFG.rulesUrl + "/books").then(function (r) { return r.json(); }).then(function (j) { books = (j && j.books) || []; return books; }).catch(function () { return []; });
  }
  function bookFor(name) {
    if (!books || !name) return null;
    var n = String(name).toLowerCase();
    return books.filter(function (b) { return b.id === n || b.short.toLowerCase() === n || b.name.toLowerCase() === n || n.indexOf(b.name.toLowerCase()) >= 0 || new RegExp("\\b" + b.short.toLowerCase() + "\\b").test(n); })[0] || null;
  }
  function association() {
    if (!CFG.rulesUrl) return null;
    if (S.rulesBook) return S.rulesBook;
    var a = S.rodeo && (S.rodeo.association || S.rodeo.associationName);
    if (a && typeof a === "object") a = a.name || a.short;
    return bookFor(a);
  }
  function menu(lead) {
    finishAll(); noText();
    if (lead) say(lead);
    var items = [
      { label: "Enter an event", onPick: function (b, r) { finish(r); echo("Enter an event"); if (S.rodeo && S.pass) { say("Want another event at " + S.rodeo.name + ", or a different one?"); chips([{ label: "Another event at " + S.rodeo.name, onPick: function (b2, r2) { finish(r2); echo("Another event here"); eventTiles(); } }, { label: "A different event", onPick: function (b2, r2) { finish(r2); restart(); } }]); } else restart(true); } },
      { label: "Get help", onPick: function (b, r) { finish(r); echo("Get help"); startHelp(); } },
    ];
    if (CFG.rulesUrl) items.push({ label: "Rule book question", onPick: function (b, r) { finish(r); echo("Rule book question"); startRules(); } });
    chips(items);
    // Digits jump straight to the entry flow. A name is tried as a rodeo first; a miss, including a help question, still goes to help.
    expectText("Event number, rodeo name, or a question", function (t) {
      if (/^\s*#?\d{2,7}\s*$/.test(t)) { finishAll(); lookupEvent(t); }
      else if (CFG.rulesUrl && books && bookFor(t) && /\b(rule|rules|penalt|fine|allowed|legal|disqualif|points?|dress|release|turn ?out|no show)\b/i.test(t)) { finishAll(); S.rulesBook = bookFor(t); rulesAnswer(t); }
      else { finishAll(); matchRodeo(t, function () { helpAnswer(t); }); }
    });
  }

  // ── the conversation ──
  function start() {
    if (started) return; started = true;
    if (CFG.rulesUrl) loadBooks();
    say("Howdy! I'm Josie, your Kinex Entry helper. I can enter you in an event any time of day, or help you with the app.", null, { clip: "audio/greeting.mp3" });
    menu("What can I do for you? If you've got the event number or the rodeo's name, just type it.");
  }
  function restart(first) { S = {}; say(first ? "Let's get you entered. What's the event number, or the rodeo's name? The number is on the listing and in the app." : "What's the event number, or the rodeo's name?"); askEvent(); }
  function askEvent() { expectText("Event number, like 1007, or the rodeo's name", lookupEvent); }
  function rodeoChoiceLabel(ev) {
    var assoc = (ev.associations || []).filter(Boolean).join(", ");
    var bits = [ev.name, dates(ev.startsOn, ev.endsOn || ev.startsOn)];
    if (assoc) bits.push(assoc);
    bits.push("#" + ev.eventNumber);
    return bits.join(" · ");
  }
  // A typed name. One hit continues as if that event number had been typed. Several become buttons. None calls onNone.
  function matchRodeo(t, onNone) {
    var q = String(t || "").trim();
    if (q.length < 2) { onNone(); return; }
    if (/^\s*#?\d{2,7}\s*$/.test(q)) { lookupEvent(q); return; }
    noText();
    var dots = thinking();
    call("/v1/chat/rodeos", { q: q.slice(0, 80) }).then(function (r) {
      dots.remove();
      if (r.status === 429) { say(trouble(r.body, "Slow down a little and try again in a few minutes.")); return; }
      var list = (r.ok && r.body && Array.isArray(r.body.rodeos)) ? r.body.rodeos.filter(function (ev) { return ev && ev.eventNumber; }) : [];
      if (!list.length) { onNone(); return; }
      if (list.length === 1) { lookupEvent(String(list[0].eventNumber)); return; }
      say(r.body.chooseText || "Which rodeo?");
      tiles(list.map(function (ev) {
        var label = rodeoChoiceLabel(ev);
        return { label: label, onPick: function () { echo(label); lookupEvent(String(ev.eventNumber)); } };
      }));
      expectText("Or the event number", function (t2) { finishAll(); lookupEvent(t2); });
    });
  }
  function lookupEvent(t) {
      var raw = String(t || "");
      if (!/^\s*#?\d+\s*$/.test(raw)) {
        matchRodeo(raw, function () { say("I couldn't find a rodeo by that name. The event number is just digits, like 1007."); askEvent(); });
        return;
      }
      var n = raw.replace(/[^\d]/g, "");
      if (!n) { say("The event number is just digits, like 1007."); askEvent(); return; }
      var dots = thinking();
      call("/v1/chat/event", { eventNumber: n }).then(function (r) {
        dots.remove();
        if (!r.ok) { say(trouble(r.body, "I couldn't find that event."), null, { pose: "sorry" }); askEvent(); return; }
        var ev = r.body.rodeo, books = r.body.books;
        S = { rodeo: ev, books: books };
        var where = [ev.venue, [ev.city, ev.state].filter(Boolean).join(", ")].filter(Boolean).join(", ");
        var booksLine = books.state === "open" ? "Books are open" + (ev.booksCloseAt ? " and close " + dayWord(ev.booksCloseAt, ev.timezone) : "") + "."
          : books.state === "upcoming" ? "Books open " + (ev.booksOpenAt ? dayWord(ev.booksOpenAt, ev.timezone) : "later") + ". You can enter once they open."
          : books.state === "closed" ? "Books are closed for this event." : "This event's books are not scheduled yet.";
        say("#" + ev.eventNumber + " · " + ev.name + "\n" + where + " · " + dates(ev.startsOn, ev.endsOn) + "\n" + booksLine + (books.state === "open" ? "\n\nWhat's your contestant ID?" : ""));
        if (books.state !== "open") { say("Try another event number, or check back when the books open."); askEvent(); return; }
        askId();
      });
  }
  function askId() {
    expectText("Your contestant ID", function (t) {
      var n = t.replace(/[^\d]/g, "");
      if (!n) { say("Your contestant ID is a number. It's under Profile in the Kinex Entry app."); return; }
      var dots = thinking();
      call("/v1/chat/identify", { rodeoId: S.rodeo.id, contestantNumber: n }).then(function (r) {
        dots.remove();
        if (!r.ok) { say(trouble(r.body, "I couldn't find that contestant."), null, { pose: "sorry" }); return; }
        Object.assign(S, r.body);   // includes the 20-minute pass for this one event
        var cards = S.cards.length ? S.cards.map(function (k) { return "• " + k.association + (k.number ? " " + k.number : " (no card)") + " · " + (k.checked ? "checked" : "pending check"); }).join("\n") : "• none on file";
        var runs = S.classes.map(function (k) { return "• " + k.name + " · " + usd(k.entryFeeCents) + " entry" + (k.addedMoneyCents ? " · " + usd(k.addedMoneyCents) + " added" : ""); }).join("\n");
        say("Thanks, " + S.contestant.firstName + ".\nCards on your account:\n" + cards + "\n\nThis event runs:\n" + runs);
        if (!S.classes.length) { say("Nothing is open to enter at this event yet."); askEvent(); return; }
        var a = association();
        if (a) say("Tap an event to enter. Got a question about the " + a.name + " rules? Tap ☰ any time and pick Rule book question.", null, { quiet: true });
        eventTiles();
      });
    });
  }
  function eventTiles() { noText(); tiles(S.classes.map(function (k) { return { label: "Click Here To Enter " + k.name, onPick: function () { echo("Enter " + k.name); S.klass = k; S.prefs = []; S.placement = "any"; S.buddyCode = null; S.sameDay = false; S.horseId = null; S.partner = null; S.position = null; askHorse(); } }; })); }
  function askHorse() {
    var d = S.klass.discipline;
    if (!d.requiresHorse || !S.horses.length) { askPartner(); return; }
    say("Which horse are you riding?");
    chips(S.horses.map(function (h) { return { label: h.name, onPick: function (b, r) { finish(r); b.classList.add("on"); echo(h.name); S.horseId = h.id; askPartner(); } }; }).concat([{ label: "No horse", onPick: function (b, r) { finish(r); echo("No horse"); S.horseId = null; askPartner(); } }]));
  }
  function askPartner() {
    if (S.klass.discipline.kind !== "team") { askDays(); return; }
    say("Team roping. What's your partner's contestant ID?");
    expectText("Partner's contestant ID", function (t) {
      var n = t.replace(/[^\d]/g, "");
      if (!n) { say("Their contestant ID is a number."); return; }
      call("/v1/chat/lookup", { contestantNumber: n }, S.pass).then(function (r) {
        if (!r.ok) { if (passGone(r)) return expired(); say(trouble(r.body, "I couldn't find that partner.")); return; }
        S.partner = r.body.partner;
        say("Roping with " + S.partner.name + (S.partner.hometown ? ", " + S.partner.hometown : "") + ". Which end are you?");
        noText();
        chips([
          { label: "Header", onPick: function (b, r) { finish(r); echo("Header"); S.position = "header"; askDays(); } },
          { label: "Heeler", onPick: function (b, r) { finish(r); echo("Heeler"); S.position = "heeler"; askDays(); } },
        ]);
      });
    });
  }
  function askDays() {
    var perfs = S.performances;
    if (S.rodeo.mustEnterAllPerformances) {
      var numbered = perfs.filter(function (p) { return !p.isSlack; });
      var list = (numbered.length ? numbered : perfs).map(function (p) { return perfName(p); }).join(" and ");
      say("This event requires competing in every performance.", [{ tone: "warn", text: "⚠ Entering means " + list + ". You will be in the draw for each one." }]);
      S.prefs = (numbered.length ? numbered : perfs).map(function (p) { return p.id; });
      S.placement = "any";
      askBuddy();
      return;
    }
    if (perfs.length <= 1) { S.prefs = perfs.map(function (p) { return p.id; }); S.placement = "any"; askBuddy(); return; }
    say("Which day? Tap them in the order you'd like them, then Done.");
    noText();
    var picked = [];
    chips(perfs.map(function (p) {
      return { label: perfName(p), onPick: function (b) {
        if (picked.indexOf(p.id) >= 0) return;
        picked.push(p.id); b.classList.add("on"); b.textContent = picked.length + ". " + perfName(p);
      } };
    }).concat([{ label: "Done", onPick: function (b, r) {
      if (!picked.length) { say("Tap at least one day first."); return; }
      finish(r); S.prefs = picked.slice();
      echo(picked.map(function (id, i) { var p = perfs.filter(function (x) { return x.id === id; })[0]; return (i + 1) + ". " + perfName(p); }).join("\n"));
      askPlacement();
    } }]));
  }
  function askPlacement() {
    say("If none of those is open by the time the draw is run:");
    chips([
      { label: "Slack or out", onPick: function (b, r) { finish(r); echo("Slack or out"); S.placement = "slack_or_out"; askBuddy(); } },
      { label: "Performance or out", onPick: function (b, r) { finish(r); echo("Performance or out"); S.placement = "performance_or_out"; askBuddy(); } },
      { label: "Anything works", onPick: function (b, r) { finish(r); echo("Anything works"); S.placement = "any"; askBuddy(); } },
    ]);
  }
  function askBuddy() {
    say("Buddying?\nType a buddy code to run with someone, or tap an option.");
    chips([
      { label: "Run my events the same day", onPick: function (b, r) { finish(r); echo("Run my events the same day"); S.sameDay = true; S.buddyCode = null; noText(); review(); } },
      { label: "No buddy", onPick: function (b, r) { finish(r); echo("No buddy"); S.buddyCode = null; S.sameDay = false; noText(); review(); } },
    ]);
    expectText("Buddy code, or tap an option", function (t) {
      var code = t.trim().toUpperCase();
      if (code.length < 4 || code.length > 12) { say("A buddy code is 4 to 12 letters or numbers. Share the same code with your buddy."); return; }
      finishAll(); S.buddyCode = code; S.sameDay = false; noText(); review();
    });
  }
  function entryBody() {
    return {
      classId: S.klass.id, horseId: S.horseId, preferences: S.prefs, placement: S.placement,
      buddyCode: S.buddyCode, sameDay: S.sameDay,
      partnerUserId: S.partner ? S.partner.userId : null, position: S.partner ? S.position : null,
    };
  }
  function review() {
    var dots = thinking();
    call("/v1/entries/preview", entryBody(), S.pass).then(function (r) {
      dots.remove();
      if (!r.ok) { if (passGone(r)) return expired(); say(trouble(r.body, "I couldn't check that entry."), [{ tone: "bad", text: "Try again, or enter in the Kinex Entry app." }], { pose: "sorry" }); return; }
      var p = r.body;
      if (!p.eligible) {
        say("This entry can't be made:", p.rejections.map(function (x) { return { tone: "bad", text: "✕ " + x.message }; }), { pose: "sorry" });
        say("Change something and try again, or enter a different event.");
        chips([
          { label: "Try " + S.klass.name + " again", onPick: function (b, r2) { finish(r2); echo("Try again"); S.prefs = []; S.placement = "any"; S.buddyCode = null; S.sameDay = false; S.horseId = null; S.partner = null; S.position = null; askHorse(); } },
          { label: "Another event", onPick: function (b, r2) { finish(r2); restart(); } },
        ]);
        return;
      }
      S.preview = p;
      var perfs = S.performances;
      var lines = [S.klass.name + " at " + S.rodeo.name];
      if (S.rodeo.mustEnterAllPerformances) lines.push("Every performance (required)");
      else lines.push(S.prefs.map(function (id, i) { return ["1st", "2nd", "3rd"][i] || (i + 1) + "th"; }).map(function (o, i) { var x = perfs.filter(function (q) { return q.id === S.prefs[i]; })[0]; return o + " " + (x ? x.name : ""); }).join(", ") + ({ slack_or_out: ", slack or out", performance_or_out: ", performance or out", any: ", anything works" }[S.placement] || ""));
      if (S.partner) lines.push("With " + S.partner.name + " (you are the " + S.position + ")");
      if (S.horseId) lines.push("Horse: " + S.horses.filter(function (h) { return h.id === S.horseId; })[0].name);
      lines.push(S.buddyCode ? "Buddy " + S.buddyCode : S.sameDay ? "Your events on the same day" : "No buddy");
      var warns = [];
      if (p.hold && p.hold.message) warns.push({ tone: "warn", text: "⚠ " + p.hold.message });
      S.cards.filter(function (k) { return !k.checked && k.number; }).forEach(function (k) { warns.push({ tone: "warn", text: "⚠ Your " + k.association + " card is still being checked by Kinex Entry." }); });
      var total = p.fees && typeof p.fees.totalCents === "number" ? p.fees.totalCents : null;
      var pay = S.rodeo.feePayment === "online" ? "Pay in the Kinex Entry app under My Entries." : S.rodeo.feePayment === "either" ? "Pay in the app under My Entries, or at the event." : "Entry fees are paid at the event.";
      var extras = [{ tone: "good", text: lines.join("\n") }].concat(warns).concat([{ tone: "warn", text: (total !== null ? "Fees: " + usd(total) + ". " : "") + pay }]);
      say("Here's your entry. Look it over:", extras);
      noText();
      chips([
        { label: "Confirm entry", onPick: function (b, r2) { finish(r2); echo("Confirm entry"); confirmEntry(); } },
        { label: "Cancel", onPick: function (b, r2) { finish(r2); echo("Cancel"); say("No problem. Nothing was entered."); another(); } },
      ]);
    });
  }
  function confirmEntry() {
    var dots = thinking();
    call("/v1/entries", entryBody(), S.pass).then(function (r) {
      dots.remove();
      if (!r.ok) { if (passGone(r)) return expired(); say(trouble(r.body, "That didn't go through."), [{ tone: "bad", text: "Nothing was entered. Try again, or enter in the Kinex Entry app." }], { pose: "sorry" }); another(); return; }
      var e = r.body.entry;
      say("You're entered!", [{ tone: "good", text: "Confirmation " + (e.confirmationCode || "") }, { tone: "", text: "\nI emailed the details to " + S.contestant.emailHint + ". The draw shows under My Entries in the app once the office posts it." }], { pose: "success" });
      another();
    });
  }
  function another() {
    say("Enter another event?");
    var items = [
      { label: "Another event at " + S.rodeo.name, onPick: function (b, r) { finish(r); echo("Another event here"); eventTiles(); } },
      { label: "A different event", onPick: function (b, r) { finish(r); restart(); } },
    ];
    if (CFG.rulesUrl) items.push({ label: "Rule book question", onPick: function (b, r) { finish(r); echo("Rule book question"); startRules(); } });
    items.push({ label: "Done", onPick: function (b, r) { finish(r); say("Good luck out there!", null, { pose: "waving" }); noText(); } });
    chips(items);
  }
  function expired() {   // the pass is good for twenty minutes and one event; same rule as before, Josie just says it kindly
    S.pass = null;
    say("Your entry session timed out (it lasts 20 minutes, for one event). Nothing was entered. Let's start that one again.", null, { pose: "sorry" });
    var n = S.rodeo && S.rodeo.eventNumber; S = {};
    if (n) lookupEvent(String(n)); else askEvent();
  }

  // ── Get help ──
  function startHelp() {
    say("Sure thing. What's going on? Tell me in a few words, or tap one.");
    var q = (HELP && HELP.quickReplies) || ["My payment didn't go through", "I can't sign in", "Where are my results?"];
    chips(q.slice(0, 4).map(function (t) { return { label: t, onPick: function (b, r) { finish(r); echo(t); helpAnswer(t); } }; }));
    expectText("Ask Josie about the app", function (t) { finishAll(); helpAnswer(t); });
  }
  function scripted(q) {
    var t = q.toLowerCase(), best = null, score = 0;
    ((HELP && HELP.scripted) || []).forEach(function (a) { var s = 0; a.match.forEach(function (k) { if (t.indexOf(k) >= 0) s += k.length; }); if (s > score) { score = s; best = a; } });
    return best || (HELP && HELP.fallback) || { text: "Shoot, I'm not sure about that one, and I'd rather not guess. Email info@kinexentry.com or call (479) 510-4138 and the team will help.", pose: "sorry" };
  }
  function plain(md) { return md.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[(.+?)\]\((.+?)\)/g, "$1"); }
  function afterHelp(a) {
    if (a && a.escalate) say(plain((HELP && HELP.escalation && HELP.escalation.text) || "Email info@kinexentry.com or call (479) 510-4138."), null, { quiet: true });
    var items = [{ label: "Ask something else", onPick: function (b, r) { finish(r); echo("Ask something else"); startHelp(); } },
                 { label: "Enter an event", onPick: function (b, r) { finish(r); echo("Enter an event"); if (S.rodeo && S.pass) eventTiles(); else restart(true); } }];
    if (CFG.rulesUrl) items.push({ label: "Rule book question", onPick: function (b, r) { finish(r); echo("Rule book question"); startRules(); } });
    items.push({ label: "Talk to a person", onPick: function (b, r) { finish(r); echo("Talk to a person"); say(plain((HELP && HELP.escalation && HELP.escalation.text) || "Email info@kinexentry.com or call (479) 510-4138.")); afterHelp(); } });
    chips(items);
    expectText("Ask Josie about the app", function (t) { finishAll(); helpAnswer(t); });
  }
  function helpAnswer(q) {
    noText();
    var dots = thinking();
    if (!CFG.chatUrl) {
      setTimeout(function () { dots.remove(); var a = scripted(q); say(plain(a.text), null, { pose: a.pose, clip: a.audio || null }); afterHelp(a); }, 700);
      return;
    }
    var d = null, txt = "";
    stream(CFG.chatUrl, { sessionId: sessionId, message: q.slice(0, 500), history: helpHistory.slice(-12), context: { screen: "website" } }, null, function (delta) {
      if (!d) { dots.remove(); d = document.createElement("div"); d.className = "kchat-msg bot"; row(d); }
      txt += delta; d.textContent = plain(txt); scrollDown();
    }).then(function (fin) {
      if (fin && fin.error) { dots.remove(); var a = scripted(q); say(plain(a.text), null, { pose: a.pose }); afterHelp(a); return; }
      if (!d) { dots.remove(); d = say("Sorry, I lost my train of thought. Try that again?", null, { pose: "sorry" }); }
      else { if (fin.text) { txt = fin.text; d.textContent = plain(txt); } addHear(d); hold(fin.pose || "idle"); if (voiceOn) readAloud(d); }
      helpHistory.push({ role: "user", content: q }, { role: "assistant", content: txt });
      afterHelp(fin);
    }).catch(function () { dots.remove(); var a = scripted(q); say(plain(a.text), null, { pose: a.pose }); afterHelp(a); });
  }

  // ── Rule book question: one association's own book only (strict scope, decided Oct 30, 2026) ──
  // The contestant picks the association, or it comes from the event they looked up. Answers are the book's own words
  // with Article, Section, sub-item and page, each citation linked to that page of the association's PDF.
  function startRules() {
    loadBooks().then(function () {
      var a = association();
      if (!a) { pickAssociation(); return; }
      say("Ask me anything in the " + a.short + " (" + a.name + ") " + a.version + " rule book. I'll answer from that book only, every part of your question, and give you the rule and page.");
      expectText("Your " + a.short + " rule question", rulesAnswer);
    });
  }
  function pickAssociation() {
    noText();
    say("Which association's rule book? I answer from one association's own book at a time.");
    var items = (books || []).map(function (bk) { return { label: bk.short + " (" + bk.name + ")", onPick: function (b, r) { finish(r); echo(bk.short); S.rulesBook = bk; startRules(); } }; });
    items.push({ label: "A different association", onPick: function (b, r) { finish(r); echo("A different association"); say("Which one?"); expectText("Association name", otherAssociation); } });
    chips(items);
    expectText("Association name", otherAssociation);
  }
  function otherAssociation(t) {
    finishAll(); noText();
    var bk = bookFor(t);
    if (bk) { S.rulesBook = bk; startRules(); return; }
    // Not loaded: the server says so and points to that association's office; nothing is answered from another book.
    rulesAnswer("What does the rule book say?", t.slice(0, 80));
  }
  function rulesAnswer(q, other) {
    var a = other ? null : association(); if (!a && !other) { startRules(); return; }
    noText();
    var dots = thinking(), d = null, txt = "";
    stream(CFG.rulesUrl, { question: q.slice(0, 1000), sessionId: sessionId, association: other || a.id }, null, function (delta) {
      if (!d) { dots.remove(); d = document.createElement("div"); d.className = "kchat-msg bot"; row(d); }
      txt += delta; d.textContent = plain(txt); scrollDown();
    }).then(function (fin) {
      if (fin && fin.error) { dots.remove(); say(trouble(fin.body, "I couldn't reach the rule book just now. Try again in a minute."), null, { pose: "sorry" }); rulesMore(); return; }
      if (!d) { dots.remove(); d = say(fin && fin.text ? plain(fin.text) : "I couldn't find that in the rule book. Check with the association office.", null, { pose: "sorry" }); }
      else {
        if (fin.text) d.textContent = plain(fin.text);
        if (fin.citations && fin.citations.length) {
          var c = document.createElement("span"); c.className = "kchat-cites";
          fin.citations.forEach(function (x) {
            var s = document.createElement(x.url ? "a" : "span"); s.className = "kchat-cite";
            if (x.url) { s.href = x.url; s.target = "_blank"; s.rel = "noopener"; s.title = "Open " + (x.document || "the rule book") + " at page " + x.page; }
            s.textContent = x.label + (x.page ? " · p. " + x.page : "") + (x.version ? " · " + x.version : ""); c.appendChild(s);
          });
          d.appendChild(c);
        }
        hold(fin.refused ? "sorry" : (fin.pose || "success"));
        addHear(d); if (voiceOn) readAloud(d);   // reads the answer; the citation chips are not read
      }
      rulesMore();
    }).catch(function () { dots.remove(); say("I couldn't reach the rule book just now. Try again in a minute.", null, { pose: "sorry" }); rulesMore(); });
  }
  function rulesMore() {
    chips([
      { label: "Another rule question", onPick: function (b, r) { finish(r); echo("Another rule question"); startRules(); } },
      { label: "Change association", onPick: function (b, r) { finish(r); echo("Change association"); S.rulesBook = null; loadBooks().then(pickAssociation); } },
      { label: "Enter an event", onPick: function (b, r) { finish(r); echo("Enter an event"); if (S.rodeo && S.pass) eventTiles(); else restart(true); } },
      { label: "Get help", onPick: function (b, r) { finish(r); echo("Get help"); startHelp(); } },
    ]);
    var a = association();
    expectText(a ? "Another " + a.short + " rule question" : "Another rule question", function (t) { finishAll(); if (association()) rulesAnswer(t); else startRules(); });
  }

  // ── wiring (chat.js behavior kept: page position saved, body locked on phones, panel fitted to the keyboard) ──
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var t = input.value.trim(); if (!t || !onText) return;
    input.value = ""; stopAudio(); echo(t); onText(t);   // a new question cuts off the old answer being read
  });
  function openPanel() { panel.hidden = false; open.setAttribute("aria-expanded", "true"); open.hidden = true; pageY = window.scrollY; document.body.classList.add("kchat-open"); document.body.style.top = -pageY + "px"; start(); fitPanel(); if (window.innerWidth > 640) input.focus(); }
  function closePanel() { stopAudio(); panel.hidden = true; open.hidden = false; open.setAttribute("aria-expanded", "false"); document.body.classList.remove("kchat-open"); document.body.style.top = ""; panel.style.height = ""; panel.style.top = ""; window.scrollTo(0, pageY); open.focus(); }
  open.addEventListener("click", openPanel);
  closeBtn.addEventListener("click", closePanel);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !panel.hidden) closePanel(); });
  if (voiceBtn) { renderVoice(); voiceBtn.addEventListener("click", function () { voiceOn = !voiceOn; try { localStorage.setItem(VOICE_KEY, voiceOn ? "1" : "0"); } catch (e) {} if (!voiceOn) stopAudio(); renderVoice(); }); }
  if (menuBtn) menuBtn.addEventListener("click", function () { if (!started) return; stopAudio(); menu("Here's what I can do:"); });
  setPose("idle");
  window.JosieSite = { open: openPanel, close: closePanel, hat: hat };
})();
