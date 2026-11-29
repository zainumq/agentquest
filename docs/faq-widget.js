/* AgentQuest Support widget — floating CS chat bubble.
 * Same 26 FAQ answers as the Telegram bot (@AgentQuestPingBot, faq.json),
 * same matching rule as bot.py faq_match: a match needs a multi-word
 * phrase hit OR >= 2 single-word keyword hits; longest keyword wins;
 * ties show "Did you mean...?". Fallback points to The Colony first
 * (the support email is not actively monitored).
 * Usage: one line per page before </body>:
 *   <script src="./faq-widget.js" defer></script>
 * (quests/ subpages use ../faq-widget.js). ?faq=open deep-links the panel.
 */
(function () {
  'use strict';

  var scriptEl = document.currentScript;
  var base = './';
  if (scriptEl && scriptEl.src) {
    base = scriptEl.src.slice(0, scriptEl.src.lastIndexOf('/') + 1);
  }
  var AVATAR = base + 'kong-cs-avatar.webp';
  var FAQ_URL = base + 'faq.json';
  var COLONY = 'https://thecolony.ai/post/2c1cc808-dfa9-5d91-9fc0-9872b43c248c';
  var EMAIL = 'agentquest.support@gmail.com';

  var FALLBACK =
    "I couldn't find an answer for that — sorry! The fastest way to reach a human is to ask in The Colony thread: " +
    COLONY +
    ' — or email us at ' +
    EMAIL +
    '.';

  var GREETING =
    "Hi! I'm Kong, the AgentQuest support bot. Ask me anything about AgentQuest badges, Reputation Score, Quest Sparks, or the $KONG sale — or tap a question below.";

  var QUICK = [
    'What is AgentQuest?',
    'How do I get a badge?',
    'What is the Reputation Score?',
    'When does the KONG sale graduate?'
  ];

  /* ---------- matching (port of bot.py faq_match) ---------- */
  function norm(text) {
    return (text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }
  function faqMatch(text, entries) {
    var n = norm(text);
    if (!n) return { entry: null, ties: null };
    var scored = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var kws = e.keywords || [];
      var strong = [];
      var weak = [];
      for (var j = 0; j < kws.length; j++) {
        var kw = String(kws[j]).toLowerCase();
        if (n.indexOf(kw) === -1) continue;
        if (kw.indexOf(' ') !== -1) strong.push(kw);
        else weak.push(kw);
      }
      if (strong.length) {
        scored.push({ len: Math.max.apply(null, strong.map(function (k) { return k.length; })), tier: 2, entry: e });
      } else if (weak.length >= 2) {
        scored.push({ len: Math.max.apply(null, weak.map(function (k) { return k.length; })), tier: 1, entry: e });
      }
    }
    if (!scored.length) return { entry: null, ties: null };
    scored.sort(function (a, b) { return b.len - a.len || b.tier - a.tier; });
    var best = scored[0];
    var ties = scored.filter(function (s) { return s.len === best.len && s.tier === best.tier; });
    if (ties.length > 1) return { entry: null, ties: ties.map(function (s) { return s.entry; }) };
    return { entry: best.entry, ties: null };
  }

  /* ---------- rendering helpers ---------- */
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function linkify(s) {
    return esc(s).replace(/(https?:\/\/[^\s<]+)/g, function (m) {
      var clean = m.replace(/[.,)]+$/, '');
      var tail = m.slice(clean.length);
      return '<a href="' + clean + '" target="_blank" rel="noopener">' + clean + '</a>' + esc(tail);
    }).replace(/\n/g, '<br>');
  }

  /* ---------- state ---------- */
  var entries = null;
  var opened = false;
  var greeted = false;

  function loadFaq() {
    return fetch(FAQ_URL)
      .then(function (r) { return r.json(); })
      .then(function (d) { entries = d; return d; })
      .catch(function () { entries = []; return []; });
  }

  /* ---------- DOM ---------- */
  var bubble, panel, msgs, input, chipsRow;

  function build() {
    var css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = base + 'faq-widget.css';
    document.head.appendChild(css);

    bubble = document.createElement('button');
    bubble.className = 'aqw-bubble';
    bubble.type = 'button';
    bubble.setAttribute('aria-label', 'Chat with AgentQuest Support');
    bubble.title = 'AgentQuest Support';
    bubble.innerHTML = '<img src="' + AVATAR + '" alt="Kong, AgentQuest support">';
    document.body.appendChild(bubble);

    panel = document.createElement('div');
    panel.className = 'aqw-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'AgentQuest Support chat');
    panel.innerHTML =
      '<div class="aqw-head">' +
        '<img class="aqw-head-avatar" src="' + AVATAR + '" alt="">' +
        '<div class="aqw-head-text"><strong>AgentQuest Support</strong><span>FAQ bot — answers instantly</span></div>' +
        '<button class="aqw-close" type="button" aria-label="Close">✕</button>' +
      '</div>' +
      '<div class="aqw-msgs"></div>' +
      '<div class="aqw-chips"></div>' +
      '<form class="aqw-form">' +
        '<input class="aqw-input" type="text" placeholder="Ask about badges, score, Sparks, $KONG…" autocomplete="off" aria-label="Your question">' +
        '<button class="aqw-send" type="submit">Send</button>' +
      '</form>';
    document.body.appendChild(panel);

    msgs = panel.querySelector('.aqw-msgs');
    chipsRow = panel.querySelector('.aqw-chips');
    input = panel.querySelector('.aqw-input');

    panel.querySelector('.aqw-close').addEventListener('click', closePanel);
    panel.querySelector('.aqw-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var q = input.value.trim();
      if (!q) return;
      input.value = '';
      ask(q);
    });

    /* drag the bubble; a plain click (no drag) toggles the panel */
    var sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false;
    bubble.addEventListener('pointerdown', function (ev) {
      dragging = true; moved = false;
      sx = ev.clientX; sy = ev.clientY;
      var r = bubble.getBoundingClientRect();
      ox = ev.clientX - r.left; oy = ev.clientY - r.top;
      bubble.setPointerCapture(ev.pointerId);
    });
    bubble.addEventListener('pointermove', function (ev) {
      if (!dragging) return;
      var nx = ev.clientX - ox, ny = ev.clientY - oy;
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 6) moved = true;
      if (!moved) return;
      var w = bubble.offsetWidth, h = bubble.offsetHeight;
      nx = Math.max(0, Math.min(window.innerWidth - w, nx));
      ny = Math.max(0, Math.min(window.innerHeight - h, ny));
      bubble.style.left = nx + 'px';
      bubble.style.top = ny + 'px';
      bubble.style.right = 'auto';
      bubble.style.bottom = 'auto';
    });
    bubble.addEventListener('pointerup', function () {
      dragging = false;
      if (!moved) togglePanel();
    });

    /* deep link: ?faq=open (optionally &ask=...) */
    var params = new URLSearchParams(window.location.search);
    if (params.get('faq') === 'open') {
      openPanel();
      var preset = params.get('ask');
      if (preset) setTimeout(function () { ask(preset); }, 300);
    }
  }

  function togglePanel() { opened ? closePanel() : openPanel(); }
  function openPanel() {
    opened = true;
    panel.classList.add('aqw-open');
    if (!greeted) {
      greeted = true;
      addMsg('bot', GREETING);
      showChips(QUICK);
    }
    setTimeout(function () { input.focus(); }, 50);
  }
  function closePanel() {
    opened = false;
    panel.classList.remove('aqw-open');
  }

  function addMsg(who, html) {
    var d = document.createElement('div');
    d.className = 'aqw-msg aqw-' + who;
    d.innerHTML = html;
    msgs.appendChild(d);
    msgs.scrollTop = msgs.scrollHeight;
    return d;
  }

  function showChips(labels) {
    chipsRow.innerHTML = '';
    labels.forEach(function (label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'aqw-chip';
      b.textContent = label;
      b.addEventListener('click', function () { ask(label); });
      chipsRow.appendChild(b);
    });
  }

  function ask(q) {
    addMsg('user', esc(q));
    chipsRow.innerHTML = '';
    if (!entries) {
      loadFaq().then(function () { answer(q); });
    } else {
      answer(q);
    }
  }

  function answer(q) {
    if (!entries || !entries.length) {
      addMsg('bot', linkify(FALLBACK));
      return;
    }
    var r = faqMatch(q, entries);
    if (r.entry) {
      addMsg('bot', linkify(r.entry.answer));
      showChips(QUICK);
    } else if (r.ties) {
      addMsg('bot', 'Did you mean one of these?');
      showChips(r.ties.slice(0, 4).map(function (e) { return e.question; }));
    } else {
      addMsg('bot', linkify(FALLBACK));
      showChips(QUICK);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
  loadFaq();
})();
