'use strict';

/* ---------------------------------------------------------------- helpers */
const $ = (sel, root = document) => root.querySelector(sel);

// Builds DOM nodes. Text always goes in as text, so names from Discord can't inject markup.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}

const LOGO = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23f0b429'/%3E%3Cpath d='M16 7l7 2.6v6.2c0 4.7-2.9 8-7 9.6-4.1-1.6-7-4.9-7-9.6V9.6L16 7z' fill='%23fff8e8'/%3E%3C/svg%3E";

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Dash': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === 'dashboard_login') {
    boot();
    throw new Error('Your session ended. Sign in again.');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

function toast(message, kind = 'ok') {
  const el = h('div', { class: `toast ${kind}`, text: message });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 8000 : 4000);
}

async function run(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
}

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { text: label }), input, hint ? h('span', { class: 'hint', text: hint }) : null);
const option = ([value, label], current) => h('option', { value, text: label, ...(String(current) === String(value) ? { selected: '' } : {}) });
const select = (opts, current) => h('select', {}, opts.map((o) => option(o, current)));
const fmtDate = (d) => new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium' }).format(new Date(d));
const fmtTime = (d) => new Intl.DateTimeFormat('en-PH', { timeStyle: 'short' }).format(new Date(d));
const initials = (name) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const roleColor = (c) => (c ? `#${c.toString(16).padStart(6, '0')}` : null);
const skeletons = (n = 5) => Array.from({ length: n }, () => h('div', { class: 'skeleton' }));
const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

/* ---------------------------------------------------------------- app state */
const app = { status: null, guilds: [], guild: null, info: null, view: 'members', events: [], es: null, poll: null, onEvent: null, renderId: 0 };

function stopBackground() {
  if (app.es) { app.es.close(); app.es = null; }
  if (app.poll) { clearInterval(app.poll); app.poll = null; }
  app.onEvent = null;
}

async function boot() {
  stopBackground();
  const root = $('#root');

  // Wire up the static login form that's already in the HTML
  const loginForm = document.getElementById('login-form');
  if (loginForm && !loginForm.dataset.wired) {
    loginForm.dataset.wired = '1';
    const pwText = document.getElementById('pw-text');
    const pwInput = document.getElementById('pw-input');
    const copyBtn = document.getElementById('copy-btn');
    const loginErr = document.getElementById('login-error');
    const loginBtn = document.getElementById('login-btn');

    // Fetch and show the password
    fetch('/api/pubpass')
      .then((r) => r.json())
      .then((d) => { const pw = d.password || ''; pwText.textContent = pw || '(not available)'; pwInput.value = pw; })
      .catch(() => { pwText.textContent = '(server offline)'; });

    // Copy button
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(pwInput.value).then(() => toast('Password copied'));
    });

    // Submit
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      loginBtn.disabled = true;
      loginErr.innerHTML = '';
      fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dash': '1' },
        body: JSON.stringify({ password: pwInput.value }),
      })
        .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
        .then(({ ok, j }) => {
          if (ok) { window.location.reload(); }
          else { loginErr.innerHTML = `<div class="notice bad">${j.error || 'Login failed.'}</div>`; loginBtn.disabled = false; }
        })
        .catch(() => { loginErr.innerHTML = '<div class="notice bad">Can\u2019t reach the server. Make sure node server.js is running.</div>'; loginBtn.disabled = false; });
    });
  }

  try {
    const s = await fetch('/api/session').then((r) => r.json());
    if (!s.authed) {
      // Not logged in — keep the static gate visible
      const gate = document.getElementById('static-login');
      if (gate) gate.style.display = '';
      return;
    }
    // Logged in — remove the gate and show the dashboard
    const gate = document.getElementById('static-login');
    if (gate) gate.remove();
    app.status = await api('GET', '/api/status');
    if (!app.status.connected) return renderConnect();
    await renderApp();
  } catch (e) {
    root.replaceChildren(h('div', { class: 'empty' },
      h('h2', { text: "Can\u2019t reach the dashboard server" }),
      h('p', { text: 'Make sure `node server.js` is still running, then reload this page.' })));
  }
}

async function fetchPublicPassword() {
  try { return (await fetch('/api/pubpass').then((r) => r.json())).password || ''; }
  catch { return ''; }
}

/* ---------------------------------------------------------------- sign in and connect */
function mountGate(formNode, headline, blurb) {
  $('#root').replaceChildren(
    h('div', { class: 'gate' },
      h('section', { class: 'gate-art' },
        h('div', { class: 'wordmark' }, h('img', { src: LOGO, alt: '', width: 28, height: 28 }), 'Mystical Essence'),
        h('div', {}, h('h1', { text: headline }), h('p', { text: blurb }))),
      h('section', { class: 'gate-form' }, formNode)));
}

const GATE_HEADLINE = 'Moderate your server from one desk.';
const GATE_BLURB = 'Mystical Essence plugs into your own Discord bot. Kick, ban and time out members, send messages, and manage webhooks without leaving this tab.';

async function renderLogin() {
  const pw = h('input', { type: 'text', autocomplete: 'current-password', required: true, spellcheck: 'false' });
  const err = h('div');
  const btn = h('button', { class: 'btn primary', type: 'submit', text: 'Sign in' });

  // Show the password visibly so visitors can log in immediately
  const pubPw = await fetchPublicPassword();
  if (pubPw) pw.value = pubPw;

  const copyBtn = h('button', {
    class: 'btn ghost small', type: 'button', text: 'Copy',
    onclick: () => { navigator.clipboard.writeText(pw.value).then(() => toast('Password copied')); },
  });

  const pwBox = h('div', { class: 'pw-display' },
    h('div', { class: 'pw-value', text: pubPw || '(not available)' }),
    copyBtn);

  const form = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      run(btn, async () => {
        try {
          await api('POST', '/api/login', { password: pw.value });
          boot();
        } catch (ex) {
          err.replaceChildren(h('div', { class: 'notice bad', text: ex.message }));
          pw.select();
        }
      });
    },
  },
  h('h2', { text: 'Sign in' }),
  h('div', { class: 'notice' },
    h('div', { style: 'font-size:13px;color:var(--muted);margin-bottom:8px;font-weight:600;', text: 'Dashboard password' }),
    pwBox),
  field('Password', pw),
  err, btn);
  mountGate(form, GATE_HEADLINE, GATE_BLURB);
  pw.focus();
  pw.select();
}

function renderConnect() {
  const tok = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'Paste the bot token' });
  const err = h('div');
  const btn = h('button', { class: 'btn primary', type: 'submit', text: 'Connect bot' });
  const form = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      run(btn, async () => {
        try {
          await api('POST', '/api/connect', { token: tok.value });
          tok.value = '';
          boot();
        } catch (ex) {
          err.replaceChildren(h('div', { class: 'notice bad', text: ex.message }));
        }
      });
    },
  },
  h('h2', { text: 'Connect your bot' }),
  h('ol', { class: 'steps' },
    h('li', {}, 'Open the ', h('b', { text: 'Discord Developer Portal' }), ', pick your application, then open ', h('b', { text: 'Bot' }), '.'),
    h('li', {}, 'Turn on ', h('b', { text: 'Server Members Intent' }), ' and save.'),
    h('li', {}, 'Press ', h('b', { text: 'Reset Token' }), ', copy it, and paste it below.')),
  field('Bot token', tok),
  h('p', { class: 'hint', text: 'The token stays on the computer running Mystical Essence. It is never sent back to your browser.' }),
  err, btn,
  h('button', { class: 'btn ghost', type: 'button', text: 'Sign out', onclick: async () => { await api('POST', '/api/logout'); boot(); } }));
  mountGate(form, GATE_HEADLINE, GATE_BLURB);
  tok.focus();
}

/* ---------------------------------------------------------------- shell */
const VIEWS = [
  ['members', 'Members', viewMembers],
  ['bans', 'Bans', viewBans],
  ['messages', 'Messages', viewMessages],
  ['webhooks', 'Webhooks', viewWebhooks],
  ['commands', 'Slash commands', viewCommands],
  ['custom', 'Custom', viewCustom],
  ['activity', 'Activity', viewActivity],
];

const GW_LABEL = { online: 'Bot online', connecting: 'Connecting', error: 'Gateway error', offline: 'Offline' };

function updatePill() {
  const pill = $('#gw');
  if (!pill) return;
  const gw = app.status.gateway;
  pill.className = `pill ${gw.state}`;
  pill.textContent = GW_LABEL[gw.state] || gw.state;
  pill.title = gw.note || '';
}

async function renderApp() {
  app.guilds = await api('GET', '/api/guilds');
  startEvents();
  app.poll = setInterval(async () => {
    try {
      app.status = await api('GET', '/api/status');
      if (!app.status.connected) boot(); else updatePill();
    } catch { /* ignore, next tick retries */ }
  }, 10000);

  const rail = h('nav', { class: 'rail', 'aria-label': 'Servers' }, h('img', { class: 'logo', src: LOGO, alt: 'Mystical Essence' }));
  const main = h('div', { class: 'main' });
  $('#root').replaceChildren(h('div', { class: 'shell' }, rail, main));

  const saved = storage.get('mep.guild');
  const first = app.guilds.find((g) => g.id === saved) || app.guilds[0];

  const drawRail = () => {
    rail.querySelectorAll('.g-btn').forEach((b) => b.remove());
    for (const g of app.guilds) {
      rail.append(h('button', {
        class: 'g-btn', type: 'button', title: g.name, 'aria-label': g.name, 'aria-current': String(app.guild === g.id),
        onclick: () => pickGuild(g.id),
      }, g.icon ? h('img', { src: g.icon, alt: '' }) : initials(g.name)));
    }
    rail.append(h('button', {
      class: 'g-btn', type: 'button', title: 'Add the bot to a server', 'aria-label': 'Add the bot to a server', text: '+',
      onclick: () => window.open(app.status.invite, '_blank', 'noopener'),
    }));
  };

  async function pickGuild(id) {
    app.guild = id;
    storage.set('mep.guild', id);
    drawRail();
    main.replaceChildren(...skeletons(3));
    try {
      app.info = await api('GET', `/api/guilds/${id}`);
    } catch (e) {
      main.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: "Couldn\u2019t open this server" }), h('p', { text: e.message })));
      return;
    }
    drawMain(main);
  }

  if (!first) {
    drawRail();
    main.replaceChildren(h('div', { class: 'empty' },
      h('h2', { text: "The bot isn\u2019t in any server yet" }),
      h('p', { text: "Invite it with the link below. Once it\u2019s in, come back and refresh the server list." }),
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: app.status.invite, target: '_blank', rel: 'noopener', text: 'Invite the bot' }),
        h('button', { class: 'btn', type: 'button', text: 'Refresh servers', onclick: () => boot() }))));
    return;
  }
  pickGuild(first.id);
}

function drawMain(main) {
  const g = app.info;
  const header = h('header', { class: 'top' },
    h('h1', { text: g.name }),
    h('span', { class: 'meta', text: g.members ? `${g.members.toLocaleString('en-PH')} members` : '' }),
    h('span', { class: 'spacer' }),
    h('span', { id: 'gw', class: 'pill' }),
    h('button', {
      class: 'btn ghost small', type: 'button', text: 'Disconnect bot',
      onclick: async (e) => {
        if (!confirm('Disconnect the bot? You can paste the token again to reconnect.')) return;
        await run(e.currentTarget, async () => { await api('POST', '/api/disconnect'); boot(); });
      },
    }),
    h('button', { class: 'btn ghost small', type: 'button', text: 'Sign out', onclick: async () => { await api('POST', '/api/logout'); boot(); } }));

  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const content = h('main', { class: 'content', id: 'content' });
  main.replaceChildren(header, tabs, content);
  updatePill();

  const drawTabs = () => {
    tabs.replaceChildren(...VIEWS.map(([key, label]) =>
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(app.view === key), text: label, onclick: () => { app.view = key; drawTabs(); showView(content); } })));
  };
  drawTabs();
  showView(content);
}

async function showView(box) {
  const rid = ++app.renderId;
  app.onEvent = null;
  box.replaceChildren(...skeletons());
  const view = VIEWS.find(([k]) => k === app.view)[2];
  try {
    await view(box, () => rid === app.renderId);
  } catch (e) {
    if (rid !== app.renderId) return;
    box.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: "Couldn\u2019t load this page" }), h('p', { text: e.message })));
  }
}

function startEvents() {
  const es = new EventSource('/api/events');
  app.es = es;
  es.addEventListener('backlog', (e) => { app.events = JSON.parse(e.data); if (app.onEvent) app.onEvent(); });
  es.onmessage = (e) => {
    app.events.push(JSON.parse(e.data));
    if (app.events.length > 300) app.events.shift();
    if (app.onEvent) app.onEvent();
  };
}

/* ---------------------------------------------------------------- members */
async function viewMembers(box, current) {
  const g = app.info;
  const roleMap = new Map(g.roles.map((r) => [r.id, r]));
  const search = h('input', { type: 'search', placeholder: 'Search by name or nickname', 'aria-label': 'Search members' });
  const rows = h('div', { class: 'rows' });
  const panel = h('aside', { class: 'case closed', 'aria-label': 'Member details' });
  box.replaceChildren(h('div', { class: 'split' }, h('div', {}, search, rows), panel));

  let debounce;
  let loadId = 0;

  const showEmptyCase = () => {
    panel.classList.add('closed');
    panel.replaceChildren(h('p', { class: 'case-empty', text: 'Pick a member to see their details and moderation options.' }));
    rows.querySelectorAll('.member').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  };

  async function load(q) {
    const id = ++loadId;
    rows.replaceChildren(...skeletons(6));
    let list;
    try {
      list = await api('GET', `/api/guilds/${g.id}/members?q=${encodeURIComponent(q)}`);
    } catch (e) {
      if (!current() || id !== loadId) return;
      rows.replaceChildren(h('div', { class: 'notice bad', text: e.message }));
      return;
    }
    if (!current() || id !== loadId) return;
    if (!list.length) {
      rows.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: q ? 'No one matches that search' : 'No members found' }), h('p', { text: q ? 'Try part of their username or nickname.' : 'Discord returned an empty list for this server.' })));
      return;
    }
    rows.replaceChildren(...list.map((m) => {
      const btn = h('button', { class: 'member', type: 'button', 'aria-pressed': 'false', onclick: () => { rows.querySelectorAll('.member').forEach((b) => b.setAttribute('aria-pressed', 'false')); btn.setAttribute('aria-pressed', 'true'); showCase(m); } },
        h('img', { class: 'avatar', src: m.avatar, alt: '', width: 40, height: 40, loading: 'lazy' }),
        h('div', { class: 'grow' }, h('div', { class: 'name', text: m.name }), h('div', { class: 'sub', text: `${m.username} \u00b7 joined ${fmtDate(m.joinedAt)}` })),
        h('div', { class: 'chips' }, m.bot ? h('span', { class: 'chip bot', text: 'Bot' }) : null, m.timeoutUntil ? h('span', { class: 'chip warn', text: 'Timed out' }) : null));
      return btn;
    }));
  }

  function showCase(m) {
    const botPos = g.botPosition;
    const top = Math.max(0, ...m.roles.map((r) => (roleMap.get(r) ? roleMap.get(r).position : 0)));
    const isOwner = m.id === g.ownerId;
    const isBot = app.status.bot && m.id === app.status.bot.id;
    const outranks = botPos != null && top >= botPos;
    const blocked = isOwner ? 'This is the server owner. Discord doesn\'t let anyone moderate the owner.'
      : isBot ? 'This is the bot itself.'
      : outranks ? 'This member\'s highest role is at or above the bot\'s role, so Discord will refuse. Drag the bot\'s role higher in Server settings \u2192 Roles.'
      : null;

    let mode = 'timeout';
    const form = h('div', { class: 'action-form' });
    const modes = h('div', { class: 'modes', role: 'group', 'aria-label': 'Action' });

    const finish = async (message) => {
      toast(message);
      showEmptyCase();
      await load(search.value.trim());
    };

    const drawForm = () => {
      modes.querySelectorAll('.mode').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
      const reason = h('input', { type: 'text', maxlength: '400', placeholder: 'Shown in the audit log' });
      const reasonField = field('Reason (optional)', reason);
      let controls;
      if (mode === 'timeout') {
        const dur = select([['5', '5 minutes'], ['60', '1 hour'], ['1440', '1 day'], ['10080', '7 days'], ['40320', '28 days'], ...(m.timeoutUntil ? [['0', 'Lift the timeout']] : [])], m.timeoutUntil ? '0' : '60');
        const btn = h('button', { class: 'btn primary', type: 'button', disabled: !!blocked, text: `Time out ${m.name}` });
        const sync = () => { btn.textContent = dur.value === '0' ? `Lift timeout for ${m.name}` : `Time out ${m.name}`; };
        dur.addEventListener('change', sync);
        sync();
        btn.addEventListener('click', () => run(btn, async () => {
          const minutes = Number(dur.value);
          await api('POST', `/api/guilds/${g.id}/timeout`, { userId: m.id, minutes, reason: reason.value, label: m.name });
          await finish(minutes ? `Timed out ${m.name}` : `Lifted timeout for ${m.name}`);
        }));
        controls = [m.timeoutUntil ? h('p', { class: 'hint', text: `Currently timed out until ${fmtDate(m.timeoutUntil)} ${fmtTime(m.timeoutUntil)}.` }) : null, field('How long', dur), reasonField, btn];
      } else if (mode === 'kick') {
        const btn = h('button', { class: 'btn danger', type: 'button', disabled: !!blocked, text: `Kick ${m.name}` });
        btn.addEventListener('click', () => run(btn, async () => {
          await api('POST', `/api/guilds/${g.id}/kick`, { userId: m.id, reason: reason.value, label: m.name });
          await finish(`Kicked ${m.name}`);
        }));
        controls = [h('p', { class: 'hint', text: 'They leave the server but can rejoin with an invite.' }), reasonField, btn];
      } else {
        const del = select([['0', 'Keep their messages'], ['1', 'Last hour'], ['24', 'Last day'], ['168', 'Last 7 days']], '0');
        const btn = h('button', { class: 'btn danger', type: 'button', disabled: !!blocked, text: `Ban ${m.name}` });
        btn.addEventListener('click', () => run(btn, async () => {
          await api('POST', `/api/guilds/${g.id}/ban`, { userId: m.id, reason: reason.value, deleteHours: Number(del.value), label: m.name });
          await finish(`Banned ${m.name}`);
        }));
        controls = [h('p', { class: 'hint', text: "They can't rejoin until you unban them from the Bans tab." }), field('Delete their messages', del), reasonField, btn];
      }
      form.replaceChildren(...controls.filter(Boolean));
    };

    for (const [key, label] of [['timeout', 'Timeout'], ['kick', 'Kick'], ['ban', 'Ban']]) {
      modes.append(h('button', { class: 'mode', type: 'button', 'data-mode': key, text: label, onclick: () => { mode = key; drawForm(); } }));
    }

    const roleChips = m.roles
      .map((r) => roleMap.get(r))
      .filter(Boolean)
      .sort((a, b) => b.position - a.position)
      .map((r) => {
        const dot = h('i');
        const c = roleColor(r.color);
        if (c) dot.style.background = c;
        return h('span', { class: 'chip' }, dot, r.name);
      });

    panel.classList.remove('closed');
    panel.replaceChildren(
      h('button', { class: 'btn quiet small case-close', type: 'button', text: 'Close', onclick: showEmptyCase }),
      h('div', { class: 'case-head' },
        h('img', { class: 'avatar big', src: m.avatar, alt: '', width: 72, height: 72 }),
        h('div', {}, h('h2', { text: m.name }), h('p', { class: 'sub', text: m.username }))),
      h('dl', { class: 'facts' },
        h('dt', { text: 'User ID' }), h('dd', { text: m.id }),
        h('dt', { text: 'Joined' }), h('dd', { text: fmtDate(m.joinedAt) }),
        h('dt', { text: 'Roles' }), h('dd', {}, roleChips.length ? h('div', { class: 'chips' }, roleChips) : 'None')),
      ...(blocked ? [h('div', { class: 'notice warn', text: blocked })] : []),
      modes, form);
    drawForm();
  }

  showEmptyCase();
  search.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => load(search.value.trim()), 300); });
  await load('');
}

/* ---------------------------------------------------------------- bans */
async function viewBans(box, current) {
  const g = app.info;
  const idInput = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'e.g. 123456789012345678', autocomplete: 'off' });
  const reasonInput = h('input', { type: 'text', maxlength: '400', placeholder: 'Shown in the audit log' });
  const list = h('div', { class: 'list' }, ...skeletons(3));

  const banBtn = h('button', { class: 'btn danger block', type: 'button', text: 'Ban user' });
  banBtn.addEventListener('click', () => run(banBtn, async () => {
    const userId = idInput.value.trim();
    await api('POST', `/api/guilds/${g.id}/ban`, { userId, reason: reasonInput.value, label: userId });
    toast(`Banned ${userId}`);
    idInput.value = '';
    reasonInput.value = '';
    await load();
  }));

  box.replaceChildren(h('div', { class: 'cards' },
    h('section', { class: 'card' },
      h('h2', { text: 'Ban by ID' }),
      h('p', { class: 'hint', text: "Works for people who aren't in the server too. Turn on Developer Mode in Discord, then right-click a user and choose Copy User ID." }),
      field('User ID', idInput), field('Reason (optional)', reasonInput), banBtn),
    h('section', { class: 'card' }, h('h2', { text: 'Banned users' }), list)));

  async function load() {
    list.replaceChildren(...skeletons(3));
    let bans;
    try { bans = await api('GET', `/api/guilds/${g.id}/bans`); } catch (e) {
      if (current()) list.replaceChildren(h('div', { class: 'notice bad', text: e.message }));
      return;
    }
    if (!current()) return;
    if (!bans.length) {
      list.replaceChildren(h('p', { class: 'hint', text: 'Nobody is banned. Banned users appear here with their reason.' }));
      return;
    }
    list.replaceChildren(...bans.map((b) => {
      const btn = h('button', { class: 'btn small', type: 'button', text: 'Unban' });
      btn.addEventListener('click', () => run(btn, async () => {
        await api('POST', `/api/guilds/${g.id}/unban`, { userId: b.id, label: b.username });
        toast(`Unbanned ${b.username}`);
        await load();
      }));
      return h('div', { class: 'item' },
        h('img', { class: 'avatar', src: b.avatar, alt: '', width: 36, height: 36, loading: 'lazy' }),
        h('div', { class: 'grow' }, h('div', { class: 'name', text: b.username }), h('div', { class: 'sub', text: b.reason || 'No reason recorded' })),
        btn);
    }));
  }
  await load();
}

/* ---------------------------------------------------------------- messages */
async function viewMessages(box, current) {
  const g = app.info;
  if (!g.channels.length) {
    box.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: 'No text channels visible' }), h('p', { text: 'The bot needs the View Channels permission to see channels in this server.' })));
    return;
  }

  const chSelect = select(g.channels.map((c) => [c.id, `#${c.name}`]), storage.get(`mep.channel.${g.id}`) || g.channels[0].id);
  const feed = h('div', { class: 'feed', 'aria-live': 'polite' });
  const text = h('textarea', { maxlength: '2000', placeholder: 'Write a message as the bot (optional if sending image)' });

  // Image URL input + live preview
  const imageInput = h('input', { type: 'url', maxlength: '500', placeholder: 'https://i.imgur.com/… (optional image URL)' });
  const imgPreviewWrap = h('div', { style: 'display:none;margin-top:6px;' });
  const imgPreviewEl = h('img', { alt: 'preview', style: 'max-width:100%;max-height:200px;border-radius:8px;border:1px solid var(--line);display:block;' });
  imgPreviewWrap.append(imgPreviewEl);
  imageInput.addEventListener('input', () => {
    const url = imageInput.value.trim();
    const valid = /^https?:\/\/.+\..+/.test(url);
    imgPreviewEl.src = valid ? url : '';
    imgPreviewWrap.style.display = valid ? '' : 'none';
    syncEmbedUI();
  });

  // Embed toggle switch
  const embedT = toggleSwitch('Send as embed', false);

  // Embed extra fields — shown when embed is ON
  const embedExtra = h('div', { style: 'display:grid;gap:8px;margin-top:8px;' });
  const embedTitleInput = h('input', { type: 'text', maxlength: '256', placeholder: 'Embed title (optional)' });
  const embedColorControl = (() => {
    const hex = '#f0b429';
    const picker = h('input', { type: 'color', value: hex, 'aria-label': 'Embed color' });
    const textIn = h('input', { type: 'text', value: hex, maxlength: '7', spellcheck: 'false', 'aria-label': 'Hex color' });
    picker.addEventListener('input', () => { textIn.value = picker.value; });
    textIn.addEventListener('input', () => { if (/^#[0-9a-fA-F]{6}$/.test(textIn.value)) picker.value = textIn.value; });
    return { node: h('div', { class: 'color-row' }, picker, textIn), value: () => /^#[0-9a-fA-F]{6}$/.test(textIn.value) ? textIn.value : picker.value };
  })();

  // Live embed preview inside the send card
  const previewBar = h('i', { style: 'border-radius:4px;background:#f0b429;' });
  const previewTitle = h('strong', { text: '' });
  const previewBody = h('p', { style: 'white-space:pre-wrap;color:#d5dceb;font-size:13px;' });
  const embedPreviewImg = h('img', { alt: '', style: 'max-width:100%;max-height:160px;border-radius:6px;margin-top:8px;display:none;' });
  const embedPreviewNode = h('div', { class: 'embed-preview', style: 'margin-top:8px;' }, previewBar, h('div', {}, previewTitle, previewBody, embedPreviewImg));

  const syncEmbedUI = () => {
    const on = embedT.get();
    embedExtra.replaceChildren(on ? field('Embed title (optional)', embedTitleInput) : null);
    embedPreviewNode.style.display = on ? '' : 'none';
    embedColorField.style.display = on ? '' : 'none';
    if (on) {
      previewBar.style.background = embedColorControl.value();
      previewTitle.textContent = embedTitleInput.value || '';
      previewBody.textContent = text.value || '';
      // Show image inside the embed preview
      const imgUrl = imageInput.value.trim();
      if (/^https?:\/\/.+\..+/.test(imgUrl)) {
        if (!embedPreviewImg.parentNode) embedPreviewNode.querySelector('div').append(embedPreviewImg);
        embedPreviewImg.src = imgUrl;
        embedPreviewImg.style.display = '';
      } else {
        embedPreviewImg.style.display = 'none';
      }
    }
  };
  embedT.node.querySelector('input[type=checkbox]').addEventListener('change', syncEmbedUI);
  embedTitleInput.addEventListener('input', syncEmbedUI);
  embedColorControl.node.querySelectorAll('input').forEach((el) => el.addEventListener('input', syncEmbedUI));
  text.addEventListener('input', syncEmbedUI);
  const embedColorField = field('Embed color', embedColorControl.node);
  syncEmbedUI();

  // Send button
  const sendBtn = h('button', { class: 'btn primary', type: 'button', text: 'Send message' });
  sendBtn.addEventListener('click', () => run(sendBtn, async () => {
    const payload = { content: text.value, imageUrl: imageInput.value.trim() };
    if (embedT.get()) {
      payload.embed = true;
      payload.embedTitle = embedTitleInput.value;
      payload.embedColor = embedColorControl.value();
    }
    await api('POST', `/api/channels/${chSelect.value}/messages`, payload);
    toast('Message sent');
    text.value = '';
    embedTitleInput.value = '';
    imageInput.value = '';
    imgPreviewWrap.style.display = 'none';
    syncEmbedUI();
    await load();
  }));

  // Transcript button — saves visible messages as a .txt download in the browser
  const transcriptBtn = h('button', { class: 'btn', type: 'button', text: '📋 Transcript' });
  transcriptBtn.addEventListener('click', () => {
    const msgs = [...feed.querySelectorAll('.msg')];
    if (!msgs.length) { toast('No messages to export.', 'bad'); return; }
    const chName = chSelect.options[chSelect.selectedIndex]?.text || 'channel';
    const lines = msgs.map((m) => {
      const author = m.querySelector('b')?.textContent || '?';
      const time = m.querySelector('time')?.textContent || '';
      const content = m.querySelector('p')?.textContent || '';
      return `[${time}] ${author}: ${content}`;
    });
    const header = [
      `=== TRANSCRIPT ===`,
      `Channel: ${chName}`,
      `Server:  ${g.name}`,
      `Exported: ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`,
      `Messages: ${lines.length}`,
      `==================`,
      '',
      ...lines,
    ].join('\n');
    const blob = new Blob([header], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `transcript-${chName.replace(/[^a-z0-9]/gi, '-')}-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Transcript downloaded');
  });

  // Purge
  const amount = h('input', { type: 'number', min: '1', max: '100', value: '10' });
  const purgeBtn = h('button', { class: 'btn danger', type: 'button', text: 'Delete messages' });

  async function load() {
    storage.set(`mep.channel.${g.id}`, chSelect.value);
    feed.replaceChildren(...skeletons(3));
    let msgs;
    try { msgs = await api('GET', `/api/channels/${chSelect.value}/messages`); } catch (e) {
      if (current()) feed.replaceChildren(h('div', { class: 'notice bad', text: e.message }));
      return;
    }
    if (!current()) return;
    if (!msgs.length) { feed.replaceChildren(h('p', { class: 'hint', text: 'No messages here yet.' })); return; }
    feed.replaceChildren(...msgs.map((m) => {
      // Build image element if present
      const imgEl = (m.imageUrl || m.embedImageUrl)
        ? h('img', { src: m.imageUrl || m.embedImageUrl, alt: '', loading: 'lazy',
            style: 'max-width:280px;max-height:200px;border-radius:8px;margin-top:4px;display:block;cursor:pointer;',
            onclick: () => window.open(m.imageUrl || m.embedImageUrl, '_blank', 'noopener') })
        : null;

      // Embed display (title + desc + optional image)
      const embedEl = (m.embedTitle || m.embedDesc) ? h('div', { class: 'embed-preview', style: 'margin-top:6px;max-width:360px;' },
        h('i', { style: `border-radius:4px;background:${m.embedColor ? '#' + m.embedColor.toString(16).padStart(6, '0') : '#f0b429'};` }),
        h('div', {},
          m.embedTitle ? h('strong', { text: m.embedTitle }) : null,
          m.embedDesc ? h('p', { style: 'white-space:pre-wrap;color:#d5dceb;font-size:13px;margin-top:4px;', text: m.embedDesc }) : null,
          m.embedImageUrl ? h('img', { src: m.embedImageUrl, alt: '', loading: 'lazy',
            style: 'max-width:100%;max-height:180px;border-radius:6px;margin-top:8px;display:block;cursor:pointer;',
            onclick: () => window.open(m.embedImageUrl, '_blank', 'noopener') }) : null
        )) : null;

      return h('div', { class: 'msg' },
        h('img', { class: 'avatar', src: m.avatar, alt: '', width: 34, height: 34, loading: 'lazy' }),
        h('div', {},
          h('div', {}, h('b', { text: m.author }), m.bot ? h('span', { class: 'chip bot', text: 'Bot' }) : null, ' ', h('time', { text: fmtTime(m.at) })),
          m.content ? h('p', { text: m.content }) : null,
          imgEl,
          embedEl));
    }));
    feed.scrollTop = feed.scrollHeight;
  }

  purgeBtn.addEventListener('click', () => run(purgeBtn, async () => {
    const n = Number(amount.value);
    const name = chSelect.options[chSelect.selectedIndex].text;
    if (!confirm(`Delete the last ${n} messages in ${name}? This can't be undone.`)) return;
    const r = await api('POST', `/api/channels/${chSelect.value}/purge`, { count: n });
    toast(`Deleted ${r.deleted} message${r.deleted === 1 ? '' : 's'}` + (r.skipped ? `. ${r.skipped} older than 14 days were skipped.` : ''));
    await load();
  }));
  chSelect.addEventListener('change', load);

  box.replaceChildren(h('div', { class: 'cards' },
    h('section', { class: 'card' },
      h('div', { class: 'row' },
        h('h2', { class: 'grow', text: 'Channel' }),
        transcriptBtn,
        h('button', { class: 'btn small', type: 'button', text: 'Refresh', onclick: load })),
      chSelect, feed,
      embedT.node,
      embedExtra,
      embedColorField,
      embedPreviewNode,
      field('Image URL (optional)', imageInput, 'Paste any https:// image link — shows as a full image in Discord'),
      imgPreviewWrap,
      text,
      h('div', { class: 'row end' }, sendBtn)),
    h('section', { class: 'card' },
      h('h2', { text: 'Clear recent messages' }),
      h('p', { class: 'hint', text: 'Deletes the newest messages in the channel selected on the left. Discord only allows this for messages newer than 14 days.' }),
      field('How many (1 to 100)', amount), h('div', { class: 'row' }, purgeBtn))));
  await load();
}

/* ---------------------------------------------------------------- webhooks */
async function viewWebhooks(box, current) {
  const g = app.info;
  const url = h('input', { type: 'url', placeholder: 'https://discord.com/api/webhooks/\u2026', autocomplete: 'off', spellcheck: 'false' });
  const uname = h('input', { type: 'text', maxlength: '80', placeholder: "Leave empty to use the webhook's name" });
  const avatar = h('input', { type: 'url', placeholder: 'https://\u2026 (optional)' });
  const text = h('textarea', { maxlength: '2000', placeholder: 'Message' });
  const sendBtn = h('button', { class: 'btn primary', type: 'button', text: 'Send message' });
  sendBtn.addEventListener('click', () => run(sendBtn, async () => {
    await api('POST', '/api/webhook/send', { url: url.value, content: text.value, username: uname.value, avatarUrl: avatar.value });
    toast('Message sent');
    text.value = '';
  }));

  const list = h('div', { class: 'list' }, ...skeletons(2));
  const chSelect = select(g.channels.map((c) => [c.id, `#${c.name}`]));
  const nameInput = h('input', { type: 'text', maxlength: '80', value: 'Mystical Essence' });
  const createBtn = h('button', { class: 'btn', type: 'button', text: 'Create webhook', disabled: !g.channels.length });
  createBtn.addEventListener('click', () => run(createBtn, async () => {
    const w = await api('POST', `/api/channels/${chSelect.value}/webhooks`, { name: nameInput.value });
    url.value = w.url;
    toast(`Created webhook ${w.name}`);
    await load();
  }));

  async function load() {
    let hooks;
    try { hooks = await api('GET', `/api/guilds/${g.id}/webhooks`); } catch (e) {
      if (current()) list.replaceChildren(h('div', { class: 'notice bad', text: /manage webhooks/i.test(e.message) ? e.message : `${e.message} The bot needs the Manage Webhooks permission.` }));
      return;
    }
    if (!current()) return;
    if (!hooks.length) { list.replaceChildren(h('p', { class: 'hint', text: 'No webhooks yet. Create one below, or paste any webhook URL on the left.' })); return; }
    const chName = new Map(g.channels.map((c) => [c.id, c.name]));
    list.replaceChildren(...hooks.map((w) => {
      const use = h('button', { class: 'btn small', type: 'button', text: 'Use', disabled: !w.url, title: w.url ? '' : 'Discord only shows the URL for webhooks this bot created.', onclick: () => { url.value = w.url; url.focus(); } });
      const del = h('button', { class: 'btn small quiet', type: 'button', text: 'Delete' });
      del.addEventListener('click', () => run(del, async () => {
        if (!confirm(`Delete the webhook "${w.name}"? Anything still using its URL will stop working.`)) return;
        await api('DELETE', `/api/webhooks/${w.id}`);
        toast(`Deleted webhook ${w.name}`);
        await load();
      }));
      return h('div', { class: 'item plain' },
        h('div', { class: 'grow' }, h('div', { class: 'name', text: w.name }), h('div', { class: 'sub', text: `#${chName.get(w.channelId) || 'unknown channel'}` })),
        h('div', { class: 'row' }, use, del));
    }));
  }

  box.replaceChildren(h('div', { class: 'cards' },
    h('section', { class: 'card' },
      h('h2', { text: 'Send through a webhook' }),
      field('Webhook URL', url), field('Display name', uname), field('Avatar image', avatar), field('Message', text),
      h('div', { class: 'row end' }, sendBtn)),
    h('section', { class: 'card' },
      h('h2', { text: 'Webhooks in this server' }), list,
      h('div', { class: 'notice', text: 'Create a new webhook for a channel. Its URL fills in on the left.' }),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Channel', chSelect)), h('div', { class: 'grow' }, field('Name', nameInput))),
      h('div', { class: 'row' }, createBtn))));
  await load();
}

/* ---------------------------------------------------------------- slash commands */
async function viewCommands(box, current) {
  const g = app.info;
  const cmds = await api('GET', `/api/guilds/${g.id}/commands`);
  if (!current()) return;
  const allOn = cmds.every((c) => c.registered);
  const gw = app.status.gateway;

  const act = h('button', { class: `btn ${allOn ? '' : 'primary'}`, type: 'button', text: allOn ? 'Remove commands from this server' : 'Add commands to this server' });
  act.addEventListener('click', () => run(act, async () => {
    await api('POST', `/api/guilds/${g.id}/commands/${allOn ? 'clear' : 'register'}`);
    toast(allOn ? 'Removed commands from this server' : 'Added commands to this server');
    await showView($('#content'));
  }));

  box.replaceChildren(h('div', { class: 'list' },
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('h2', { text: 'Slash commands' }), h('p', { class: 'hint', text: 'Add these once. Moderators get the moderation commands. Everyone can use /birthday. Edit the custom ones on the Custom tab.' })),
      act),
    gw.state !== 'online' ? h('div', { class: 'notice warn', text: `Commands only respond while the bot is online. Status: ${GW_LABEL[gw.state] || gw.state}.${gw.note ? ` ${gw.note}` : ''}` }) : null,
    ...cmds.map((c) => h('div', { class: 'cmd' },
      h('div', { class: 'grow' },
        h('code', { text: `/${c.name}` }),
        h('div', { class: 'sub', text: `${c.description} Needs ${c.needs}.` })),
      h('div', { class: 'row' },
        h('span', { class: `chip ${c.registered ? 'ok' : 'warn'}`, text: c.registered ? 'Added' : 'Not added' }),
        c.kind === 'custom' ? h('button', {
          class: 'btn small', type: 'button', text: 'Customize',
          onclick: () => {
            app.customFeature = c.name;
            const tab = [...document.querySelectorAll('.tab')].find((b) => b.textContent === 'Custom');
            if (tab) tab.click();
          },
        }) : null)))));
}

/* ---------------------------------------------------------------- custom commands */
const CUSTOM_LIST = [
  ['verification', '/verification', 'Posts a button. The member who clicks it receives the role you pick.'],
  ['birthday', '/birthday', 'Members run /birthday set. Mystical Essence announces them in the channel on that day.'],
  ['welcomer', '/welcomer', 'Sends this embed when someone joins. /welcomer posts a sample.'],
  ['reactionroles', '/reactionroles', 'Buttons add or remove a role. Discord does not allow a space in the command name.'],
  ['ticket', '/ticket', 'Posts a button that opens a private channel for that member.'],
  ['events', '/events', '/events create posts an embed in this color. Members tap Interested.'],
  ['giveaway', '/giveaway', '/giveaway start posts an Enter button. Mystical Essence draws winners when the timer ends.'],
];

function channelChoices(channels, current, blank) {
  return select([['', blank], ...channels.map((c) => [c.id, `#${c.name}`])], current || '');
}
function roleChoices(roles, current, blank) {
  return select([['', blank], ...roles.map((r) => [r.id, r.name])], current || '');
}
function colorControl(value, onChange) {
  const hex = /^#[0-9a-fA-F]{6}$/.test(value || '') ? value : '#f0b429';
  const picker = h('input', { type: 'color', value: hex, 'aria-label': 'Embed color' });
  const text = h('input', { type: 'text', value: hex, maxlength: '7', spellcheck: 'false', 'aria-label': 'Hex color' });
  const push = () => onChange(text.value);
  picker.addEventListener('input', () => { text.value = picker.value; push(); });
  text.addEventListener('input', () => {
    if (/^#[0-9a-fA-F]{6}$/.test(text.value)) { picker.value = text.value; push(); }
  });
  return { node: h('div', { class: 'color-row' }, picker, text), value: () => (/^#[0-9a-fA-F]{6}$/.test(text.value) ? text.value : picker.value) };
}

// Styled toggle switch. Returns { node, get, set }.
function toggleSwitch(labelText, checked, onChange) {
  const cb = h('input', { type: 'checkbox', checked: Boolean(checked) });
  const track = h('span', { class: 'toggle-track' });
  const stateSpan = h('span', { class: 'toggle-state', text: checked ? 'ON' : 'OFF' });
  const wrap = h('label', { class: 'toggle-wrap' }, cb, track,
    h('span', { class: 'toggle-label' }, labelText, stateSpan));
  cb.addEventListener('change', () => {
    stateSpan.textContent = cb.checked ? 'ON' : 'OFF';
    if (onChange) onChange(cb.checked);
  });
  return {
    node: h('div', { class: 'toggle-row' }, wrap),
    get: () => cb.checked,
    set: (v) => { cb.checked = Boolean(v); stateSpan.textContent = cb.checked ? 'ON' : 'OFF'; },
  };
}

async function viewCustom(box, current) {
  const g = app.info;
  app.customFeature = CUSTOM_LIST.some(([key]) => key === app.customFeature) ? app.customFeature : 'verification';
  let cfg;
  try { cfg = await api('GET', `/api/guilds/${g.id}/custom`); }
  catch (e) {
    if (current()) box.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: "Couldn\u2019t load custom commands" }), h('p', { text: e.message })));
    return;
  }
  if (!current()) return;

  const picks = h('div', { class: 'list' });
  const editor = h('div');
  box.replaceChildren(h('div', { class: 'custom-wrap' }, picks, editor));

  const drawPicks = () => {
    picks.replaceChildren(...CUSTOM_LIST.map(([key, slash, blurb]) => h('button', {
      class: 'pick', type: 'button', 'aria-pressed': String(app.customFeature === key),
      onclick: () => { app.customFeature = key; drawPicks(); drawEditor(); },
    }, h('code', { text: slash }), h('span', { text: blurb }))));
  };

  const drawEditor = () => {
    const key = app.customFeature;
    const meta = CUSTOM_LIST.find(([k]) => k === key);
    const data = cfg[key] || {};
    const previewBar = h('i');
    const previewTitle = h('strong');
    const previewBody = h('p');
    const preview = h('div', { class: 'embed-preview' }, previewBar, h('div', {}, previewTitle, previewBody));
    const paint = (color, title, body) => {
      previewBar.style.background = color;
      previewTitle.textContent = title || 'Embed';
      previewBody.textContent = body || '';
    };
    const color = colorControl(data.color, (c) => paint(c, previewTitle.textContent, previewBody.textContent));
    const channel = channelChoices(g.channels, data.channelId, 'Select a channel');
    const imgInput = h('input', { type: 'url', maxlength: '500', value: data.imageUrl || '', placeholder: 'https://i.imgur.com/yourimage.png (optional)' });
    const fields = [field('Channel', channel), field('Embed color', color.node), field('Image URL (shown below text in embed)', imgInput), preview];
    const body = {};

    const watch = (input, titleFrom, bodyFrom) => {
      const runPaint = () => paint(color.value(), titleFrom(), bodyFrom());
      input.addEventListener('input', runPaint);
      channel.addEventListener('change', runPaint);
      runPaint();
    };

    if (key === 'verification' || key === 'welcomer' || key === 'reactionroles' || key === 'ticket') {
      const title = h('input', { type: 'text', maxlength: '256', value: data.title || '' });
      const description = h('textarea', { maxlength: '500', value: data.description || '' });
      fields.splice(1, 0, field('Title', title), field('Description', description));
      watch(title, () => title.value, () => description.value);
      description.addEventListener('input', () => paint(color.value(), title.value, description.value));
      body.read = () => ({ channelId: channel.value, title: title.value, description: description.value, color: color.value(), imageUrl: imgInput.value.trim() });
    }

    if (key === 'verification') {
      const role = roleChoices(g.roles, data.roleId, 'Select a role');
      const label = h('input', { type: 'text', maxlength: '80', value: data.buttonLabel || 'Verify' });
      fields.splice(2, 0, field('Verified role', role), field('Button label', label));
      const read = body.read;
      body.read = () => ({ ...read(), roleId: role.value, buttonLabel: label.value });
    } else if (key === 'ticket') {
      const category = select([['', 'No category'], ...(g.categories || []).map((c) => [c.id, c.name])], data.categoryId || '');
      const staff = roleChoices(g.roles, data.staffRoleId, 'No staff role');
      const label = h('input', { type: 'text', maxlength: '80', value: data.buttonLabel || 'Open ticket' });

      // --- Toggle embed (toggle switch) ---
      const embedT = toggleSwitch('Show embed (title + description + order confirmation)', data.embedEnabled !== false);
      const confirmPreview = h('div', { class: 'embed-preview', style: 'margin-top:8px;' },
        h('i', { style: `border-radius:4px;background:${data.color || '#f0b429'};` }),
        h('div', {},
          h('strong', { text: '🎠✨. Order Confirmation  🤍⁺' }),
          h('p', { style: 'white-space:pre-wrap;color:#d5dceb;font-size:13px;margin-top:6px;', text: '{ 1 } 🧸 bot package\n₱00.00 ｡ robux\n🐾 notes: none' })));
      const syncEmbed = () => { confirmPreview.style.opacity = embedT.get() ? '1' : '0.35'; };
      embedT.node.querySelector('input[type=checkbox]').addEventListener('change', syncEmbed);
      syncEmbed();

      // --- Toggle transcript (toggle switch) ---
      const transcriptChBox = h('div', { style: 'display:grid;gap:8px;margin-top:8px;' });
      const transcriptChannel = channelChoices(g.channels, data.transcriptChannelId, 'Select transcript channel');
      const transcriptChannelField = field('Transcript channel', transcriptChannel, 'The bot sends a .txt file here when a ticket is closed.');
      const transcriptT = toggleSwitch('Save transcript on close', Boolean(data.transcriptEnabled), (on) => {
        transcriptChBox.replaceChildren(on ? transcriptChannelField : null);
      });
      transcriptChBox.replaceChildren(data.transcriptEnabled ? transcriptChannelField : null);

      // --- Toggle @everyone (toggle switch) ---
      const everyoneT = toggleSwitch('Ping @everyone when panel is posted', Boolean(data.mentionEveryone));

      // --- Ticket categories (multi-button) with per-button Order form toggle ---
      let cats = Array.isArray(data.categories) && data.categories.length
        ? data.categories.map((c) => ({ id: c.id, label: c.label, useForm: Boolean(c.useForm) }))
        : [];
      const catBox = h('div', { style: 'display:grid;gap:6px;margin-top:4px;' });
      const drawCats = () => {
        catBox.replaceChildren(...cats.map((cat, index) => {
          const idInput = h('input', { type: 'text', maxlength: '30', value: cat.id || '', placeholder: 'ID e.g. orders', style: 'flex:1;min-width:70px;' });
          const labelInput = h('input', { type: 'text', maxlength: '80', value: cat.label || '', placeholder: 'Button label', style: 'flex:2;min-width:100px;' });

          // Compact inline toggle switch for "Order form"
          const formCb = h('input', { type: 'checkbox', checked: Boolean(cat.useForm) });
          const formTrack = h('span', { class: 'toggle-track' });
          const formStateText = h('span', { style: 'font-size:11px;color:var(--muted);', text: cat.useForm ? 'ON' : 'OFF' });
          const formToggle = h('label', { class: 'toggle-wrap', title: 'Show order form pop-up on click', style: 'gap:6px;' },
            formCb, formTrack,
            h('span', { style: 'display:flex;flex-direction:column;line-height:1.2;', },
              h('span', { style: 'font-size:11px;font-weight:600;color:var(--text);white-space:nowrap;', text: 'Order form' }),
              formStateText));
          formCb.addEventListener('change', () => { cat.useForm = formCb.checked; formStateText.textContent = formCb.checked ? 'ON' : 'OFF'; });

          idInput.addEventListener('input', () => { cat.id = idInput.value.trim().replace(/[^a-z0-9_-]/gi, '').toLowerCase(); });
          labelInput.addEventListener('input', () => {
            cat.label = labelInput.value;
            if (!cat.id) { cat.id = labelInput.value.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30); idInput.value = cat.id; }
          });
          return h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 10px;background:var(--raised);border-radius:10px;border:1px solid var(--line);' },
            idInput, labelInput, formToggle,
            h('button', { class: 'btn small quiet', type: 'button', text: '✕',
              onclick: () => { cats.splice(index, 1); drawCats(); } }));
        }), cats.length < 20 ? h('button', { class: 'btn small', type: 'button', text: '+ Add button',
          onclick: () => { cats.push({ id: '', label: '', useForm: false }); drawCats(); } }) : null);
      };
      drawCats();
      const catHint = h('span', { class: 'hint', text: 'Each button opens a ticket. Turn on "Order form" to show a pop-up (item, qty, price, payment, notes) before creating the ticket.' });

      fields.splice(2, 0,
        field('Category for new tickets', category),
        field('Staff role', staff),
        field('Button label (single button fallback)', label),
        h('label', { class: 'field' }, h('span', { text: 'Ticket buttons (categories)' }), catBox, catHint),
        h('div', { class: 'field' }, h('span', { text: 'Embed' }), embedT.node, confirmPreview),
        h('div', { class: 'field' }, h('span', { text: 'Transcript' }), transcriptT.node, transcriptChBox),
        h('div', { class: 'field' }, h('span', { text: 'Mention' }), everyoneT.node)
      );

      const read = body.read;
      body.read = () => ({
        ...read(),
        categoryId: category.value,
        staffRoleId: staff.value,
        buttonLabel: label.value,
        embedEnabled: embedT.get(),
        transcriptEnabled: transcriptT.get(),
        transcriptChannelId: transcriptChannel.value,
        mentionEveryone: everyoneT.get(),
        categories: cats.filter((c) => c.id && c.label),
      });
    } else if (key === 'birthday') {
      const title = h('input', { type: 'text', maxlength: '256', value: data.title || 'Birthday' });
      const message = h('textarea', { maxlength: '500', value: data.message || '' });
      const zone = select(['Asia/Manila', 'Asia/Singapore', 'Asia/Tokyo', 'UTC', 'America/New_York', 'Europe/London'].map((z) => [z, z]), data.timezone || 'Asia/Manila');
      fields.splice(1, 0, field('Title', title), field('Message', message, 'Use {user}, {username}, and {server}.'), field('Timezone', zone));
      watch(message, () => title.value, () => message.value);
      title.addEventListener('input', () => paint(color.value(), title.value, message.value));
      body.read = () => ({ channelId: channel.value, title: title.value, message: message.value, color: color.value(), timezone: zone.value, imageUrl: imgInput.value.trim() });
      fields.push(h('p', { class: 'hint', text: `${(data.entries || []).length} birthday${(data.entries || []).length === 1 ? '' : 's'} saved by members.` }));
    } else if (key === 'welcomer') {
      fields.push(h('p', { class: 'hint', text: 'Placeholders: {user} {username} {server} {count}. Joins only arrive when Server Members Intent is on.' }));
    } else if (key === 'reactionroles') {
      let roles = (data.roles || []).map((r) => ({ roleId: r.roleId, label: r.label }));
      const roleBox = h('div', { class: 'list' });
      const drawRoles = () => {
        roleBox.replaceChildren(...roles.map((row, index) => {
          const role = roleChoices(g.roles, row.roleId, 'Select a role');
          const label = h('input', { type: 'text', maxlength: '80', value: row.label || '', placeholder: 'Button label' });
          role.addEventListener('change', () => {
            row.roleId = role.value;
            if (!label.value) {
              const found = g.roles.find((r) => r.id === role.value);
              if (found) { row.label = found.name; label.value = found.name; }
            }
          });
          label.addEventListener('input', () => { row.label = label.value; });
          return h('div', { class: 'role-row' }, role, label, h('button', {
            class: 'btn small quiet', type: 'button', text: 'Remove',
            onclick: () => { roles.splice(index, 1); drawRoles(); },
          }));
        }), roles.length >= 20 ? null : h('button', {
          class: 'btn small', type: 'button', text: 'Add role',
          onclick: () => { roles.push({ roleId: '', label: '' }); drawRoles(); },
        }));
      };
      drawRoles();
      fields.splice(2, 0, field('Roles', roleBox, 'Up to 20 buttons. Clicking again removes the role.'));
      const read = body.read;
      body.read = () => ({ ...read(), roles, imageUrl: imgInput.value.trim() });
    } else if (key === 'events' || key === 'giveaway') {
      paint(color.value(), key === 'events' ? 'Event' : 'Giveaway', 'The color and channel are saved here. The slash command fills in the rest.');
      body.read = () => ({ channelId: channel.value, color: color.value(), imageUrl: imgInput.value.trim() });
    }

    const saveBtn = h('button', { class: 'btn', type: 'button', text: 'Save' });
    const postBtn = h('button', { class: 'btn primary', type: 'button', text: key === 'welcomer' ? 'Send sample' : key === 'giveaway' ? 'Save' : 'Save and post panel' });
    if (key === 'birthday' || key === 'events') postBtn.textContent = 'Save';
    saveBtn.addEventListener('click', () => run(saveBtn, async () => {
      cfg = await api('PUT', `/api/guilds/${g.id}/custom/${key}`, body.read());
      toast('Saved');
    }));
    if (key !== 'birthday' && key !== 'events' && key !== 'giveaway') {
      postBtn.addEventListener('click', () => run(postBtn, async () => {
        cfg = await api('PUT', `/api/guilds/${g.id}/custom/${key}`, body.read());
        await api('POST', `/api/guilds/${g.id}/custom/${key}/post`, {});
        toast(key === 'welcomer' ? 'Sample sent' : 'Panel posted');
      }));
    } else {
      postBtn.remove();
    }

    const extra = [];
    if (key === 'events') {
      const title = h('input', { type: 'text', maxlength: '200', placeholder: 'Friday movie night' });
      const description = h('textarea', { maxlength: '1000', placeholder: 'What is happening' });
      const when = h('input', { type: 'text', maxlength: '100', placeholder: 'Friday 8:00 PM' });
      const go = h('button', { class: 'btn primary', type: 'button', text: 'Post event' });
      go.addEventListener('click', () => run(go, async () => {
        cfg = await api('PUT', `/api/guilds/${g.id}/custom/events`, body.read());
        await api('POST', `/api/guilds/${g.id}/custom/events/post`, { title: title.value, description: description.value, when: when.value });
        toast('Event posted');
        title.value = ''; description.value = ''; when.value = '';
        cfg = await api('GET', `/api/guilds/${g.id}/custom`);
      }));
      extra.push(h('h2', { text: 'Post an event' }), field('Title', title), field('Description', description), field('When', when), go);
    }
    if (key === 'giveaway') {
      const prize = h('input', { type: 'text', maxlength: '200', placeholder: 'Nitro' });
      const minutes = h('input', { type: 'number', min: '1', max: '43200', value: '60' });
      const winners = h('input', { type: 'number', min: '1', max: '20', value: '1' });
      const go = h('button', { class: 'btn primary', type: 'button', text: 'Start giveaway' });
      const active = h('div', { class: 'list' });
      const drawActive = () => {
        const items = (cfg.giveaway && cfg.giveaway.items) || [];
        active.replaceChildren(...(items.length ? items.map((item) => {
          const end = h('button', { class: 'btn small danger', type: 'button', text: 'End' });
          end.addEventListener('click', () => run(end, async () => {
            await api('POST', `/api/guilds/${g.id}/custom/giveaway/post`, { action: 'end', id: item.id });
            cfg = await api('GET', `/api/guilds/${g.id}/custom`);
            toast('Giveaway ended');
            drawActive();
          }));
          return h('div', { class: 'item plain' },
            h('div', { class: 'grow' }, h('div', { class: 'name', text: item.prize }), h('div', { class: 'sub', text: `${item.entries} entries \u00b7 ${item.winners} winner${item.winners === 1 ? '' : 's'}` })),
            end);
        }) : [h('p', { class: 'hint', text: 'No active giveaway.' })]));
      };
      go.addEventListener('click', () => run(go, async () => {
        cfg = await api('PUT', `/api/guilds/${g.id}/custom/giveaway`, body.read());
        await api('POST', `/api/guilds/${g.id}/custom/giveaway/post`, { prize: prize.value, minutes: Number(minutes.value), winners: Number(winners.value) });
        cfg = await api('GET', `/api/guilds/${g.id}/custom`);
        toast('Giveaway started');
        prize.value = '';
        drawActive();
      }));
      drawActive();
      extra.push(h('h2', { text: 'Start a giveaway' }), field('Prize', prize), field('Minutes', minutes), field('Winners', winners), go, h('h2', { text: 'Active' }), active);
    }

    const actions = h('div', { class: 'row' }, saveBtn, key !== 'birthday' && key !== 'events' && key !== 'giveaway' ? postBtn : null);
    editor.replaceChildren(
      h('section', { class: 'card' },
        h('h2', { text: meta[1] }),
        h('p', { class: 'hint', text: meta[2] }),
        ...fields,
        actions,
        ...extra));
  };

  drawPicks();
  drawEditor();
}

/* ---------------------------------------------------------------- activity */
async function viewActivity(box) {
  const g = app.info;
  const log = h('div', { class: 'log' });
  const draw = () => {
    const mine = app.events.filter((e) => !e.guildId || e.guildId === g.id).slice(-100).reverse();
    if (!mine.length) {
      log.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: 'Nothing yet' }), h('p', { text: 'Joins, leaves, bans, slash command use and actions from this dashboard show up here as they happen.' })));
      return;
    }
    log.replaceChildren(...mine.map((e) => h('div', { class: 'log-row' },
      h('time', { datetime: new Date(e.t).toISOString(), text: fmtTime(e.t) }),
      h('span', { class: `tag ${e.type}`, text: e.type }),
      h('span', { text: e.text }))));
  };
  box.replaceChildren(log);
  draw();
  app.onEvent = draw;
}

boot();
