'use strict';
/*
 * Mystical Essence: self-hosted Discord moderation dashboard.
 * No dependencies. Needs Node 22+ (built-in fetch and WebSocket).
 *
 * The bot token lives only in this process. The browser never receives it.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createCustom } = require('./custom');

// ---------------------------------------------------------------- config
(function loadEnvFile() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let v = m[2];
      if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
      if (!(m[1] in process.env)) process.env[m[1]] = v;
    }
  } catch { /* no .env file, that's fine */ }
})();

const PORT = Number(process.env.PORT) || 3000;
// Local runs stay on this machine. Hosts that set PORT (Railway, Render, a VPS) listen on every interface.
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const API = process.env.DISCORD_API_BASE || 'https://discord.com/api/v10';
const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const GATEWAY_ON = process.env.DISCORD_GATEWAY !== 'off';
const PUBLIC_DIR = path.join(__dirname, 'public');

let ADMIN_PASSWORD = 'yeriwebsite123';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- persist token to .env
const ENV_FILE = path.join(__dirname, '.env');

function saveTokenToEnv(token) {
  let raw = '';
  try { raw = fs.readFileSync(ENV_FILE, 'utf8'); } catch { /* file may not exist yet */ }

  // Update or insert DISCORD_TOKEN line
  const lines = raw.split(/\r?\n/);
  const idx = lines.findIndex((l) => /^\s*#?\s*DISCORD_TOKEN\s*=/.test(l));
  const newLine = token ? `DISCORD_TOKEN=${token}` : '# DISCORD_TOKEN=';

  if (idx >= 0) {
    lines[idx] = newLine;
  } else {
    // Append after ADMIN_PASSWORD line if present, otherwise at end
    const after = lines.findIndex((l) => /^\s*ADMIN_PASSWORD\s*=/.test(l));
    if (after >= 0) lines.splice(after + 1, 0, newLine);
    else lines.push(newLine);
  }

  try {
    const tmp = ENV_FILE + '.tmp';
    fs.writeFileSync(tmp, lines.join('\n'), 'utf8');
    fs.renameSync(tmp, ENV_FILE);
  } catch (e) {
    console.error('Could not save token to .env:', e.message);
  }
}

// ---------------------------------------------------------------- state
const state = {
  token: null,
  bot: null,          // { id, username, avatar }
  appId: null,
  membersIntent: false,
  gateway: { state: 'offline', note: '' },
};
const events = [];            // activity log, newest last
const sseClients = new Set();
const sessions = new Map();   // sid -> expiry
const loginFails = new Map(); // ip -> { n, until }

function pushEvent(type, text, guildId) {
  const ev = { t: Date.now(), type, text, guildId: guildId || null };
  events.push(ev);
  if (events.length > 300) events.shift();
  const frame = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of sseClients) res.write(frame);
}

// ---------------------------------------------------------------- helpers
class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const SNOWFLAKE = /^\d{15,25}$/;
function snowflake(v, label = 'ID') {
  if (typeof v !== 'string' || !SNOWFLAKE.test(v.trim())) {
    throw new HttpError(400, `${label} must be a Discord ID (15 to 25 digits).`);
  }
  return v.trim();
}
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const snowflakeTime = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);
const cleanText = (v, max) => String(v ?? '').slice(0, max);

function friendlyDiscordError(status, data) {
  const code = data && data.code;
  switch (code) {
    case 50013:
      return 'Discord refused. The bot is missing a permission, or the target’s highest role is above the bot’s role. Move the bot’s role higher in Server settings → Roles.';
    case 50001:
      return 'Missing access. The bot can’t see that server or channel.';
    case 10007:
      return 'That user isn’t in this server.';
    case 10013:
      return 'Discord doesn’t know that user ID.';
    case 10026:
      return 'That user isn’t banned.';
    case 10003:
      return 'That channel no longer exists.';
    case 10015:
      return 'That webhook no longer exists.';
    default:
  }
  if (status === 401) return 'Discord rejected the bot token. Reconnect with a fresh token.';
  if (data && typeof data === 'object' && data.message) {
    const detail = data.errors ? ` ${JSON.stringify(data.errors).slice(0, 300)}` : '';
    return `${data.message}.${detail}`.replace(/\.\./g, '.');
  }
  return `Discord returned an error (${status}).`;
}

async function discordRaw(method, route, { body, reason, token } = {}, attempt = 0) {
  const headers = {
    Authorization: `Bot ${token}`,
    'User-Agent': 'DiscordBot (https://Mystical Essence.local, 1.0)',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(cleanText(reason, 480));
  const res = await fetch(API + route, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429 && attempt < 3) {
    const j = await res.json().catch(() => ({}));
    await sleep(Math.ceil((j.retry_after || 1) * 1000) + 100);
    return discordRaw(method, route, { body, reason, token }, attempt + 1);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    // A Discord 401 must not look like a dashboard logout, so report it as 502.
    const status = res.status === 401 ? 502 : res.status;
    throw new HttpError(status, friendlyDiscordError(res.status, data), data && data.code);
  }
  return data;
}

function discord(method, route, opts = {}) {
  if (!state.token) throw new HttpError(409, 'The bot isn’t connected. Add the bot token first.');
  return discordRaw(method, route, { ...opts, token: state.token });
}

const custom = createCustom({
  discord, HttpError, cleanText, pushEvent, getState: () => state,
});

// ---------------------------------------------------------------- bot connection
function cleanToken(raw) {
  let t = String(raw || '').trim().replace(/^bot\s+/i, '');
  if (/^(['"]).*\1$/.test(t)) t = t.slice(1, -1).trim();
  return t;
}

async function connectBot(rawToken) {
  const token = cleanToken(rawToken);
  if (!token || /\s/.test(token) || token.length < 40) {
    throw new HttpError(400, 'That doesn’t look like a bot token. Copy it again from the Developer Portal (Bot → Reset Token).');
  }
  let me;
  try {
    me = await discordRaw('GET', '/users/@me', { token });
  } catch (e) {
    if (e.status === 502 || e.status === 401) {
      throw new HttpError(400, 'Discord rejected that token. Reset it in the Developer Portal and paste the new one.');
    }
    throw e;
  }
  let app = null;
  try { app = await discordRaw('GET', '/oauth2/applications/@me', { token }); } catch { /* optional */ }

  stopGateway();
  state.token = token;
  state.bot = { id: me.id, username: me.username, avatar: me.avatar };
  state.appId = (app && app.id) || me.id;
  const flags = Number((app && app.flags) || 0);
  state.membersIntent = (flags & ((1 << 14) | (1 << 15))) !== 0;
  pushEvent('system', `Connected as ${me.username}`);
  saveTokenToEnv(token);
  custom.start();
  if (GATEWAY_ON) startGateway(true);
  else state.gateway = { state: 'offline', note: 'Gateway disabled.' };
}

function disconnectBot() {
  custom.stop();
  stopGateway();
  state.token = null;
  state.bot = null;
  state.appId = null;
  state.membersIntent = false;
  state.gateway = { state: 'offline', note: '' };
  saveTokenToEnv('');
  pushEvent('system', 'Disconnected the bot');
}

// Bot permission bits used for the invite link.
const INVITE_PERMS =
  (1n << 1n) |   // Kick members
  (1n << 2n) |   // Ban members
  (1n << 10n) |  // View channels
  (1n << 11n) |  // Send messages
  (1n << 13n) |  // Manage messages
  (1n << 16n) |  // Read message history
  (1n << 29n) |  // Manage webhooks
  (1n << 40n) |  // Timeout members
  (1n << 4n) |   // Manage channels (tickets)
  (1n << 28n);   // Manage roles (verification and reaction roles)

function inviteUrl() {
  if (!state.appId) return null;
  const q = new URLSearchParams({
    client_id: state.appId,
    scope: 'bot applications.commands',
    permissions: INVITE_PERMS.toString(),
  });
  return `https://discord.com/oauth2/authorize?${q}`;
}

// ---------------------------------------------------------------- gateway
let gw = null;

function setGateway(st, note = '') {
  state.gateway = { state: st, note };
}

function stopGateway() {
  if (!gw) return;
  gw.closed = true;
  clearInterval(gw.hb);
  clearTimeout(gw.retryTimer);
  try { gw.ws && gw.ws.close(1000); } catch { /* already closed */ }
  gw = null;
}

function startGateway(withMembers) {
  stopGateway();
  const g = { ws: null, hb: null, seq: null, alive: true, closed: false, members: withMembers, retry: 0, retryTimer: null };
  gw = g;
  openGateway(g);
}

function openGateway(g) {
  if (g.closed) return;
  setGateway('connecting', g.members ? '' : 'Running without the Server Members Intent: joins and leaves won’t show in Activity.');
  const ws = new WebSocket(GATEWAY_URL);
  g.ws = ws;
  ws.addEventListener('message', (ev) => {
    try { onGateway(g, JSON.parse(ev.data)); } catch (e) { console.error('gateway message error:', e.message); }
  });
  ws.addEventListener('close', (ev) => onGatewayClose(g, ev.code));
  ws.addEventListener('error', () => { /* close handler does the work */ });
}

const gwSend = (g, payload) => { if (g.ws && g.ws.readyState === 1) g.ws.send(JSON.stringify(payload)); };

function onGateway(g, msg) {
  if (g.closed) return;
  if (msg.s != null) g.seq = msg.s;
  switch (msg.op) {
    case 10: { // Hello
      const interval = msg.d.heartbeat_interval;
      clearInterval(g.hb);
      g.alive = true;
      setTimeout(() => gwSend(g, { op: 1, d: g.seq }), interval * Math.random());
      g.hb = setInterval(() => {
        if (!g.alive) { try { g.ws.close(4000); } catch { /* ignore */ } return; }
        g.alive = false;
        gwSend(g, { op: 1, d: g.seq });
      }, interval);
      const intents = 1 | 4 | (g.members ? 2 : 0); // guilds, moderation, members
      gwSend(g, {
        op: 2,
        d: {
          token: state.token,
          intents,
          properties: { os: process.platform, browser: 'Mystical Essence', device: 'Mystical Essence' },
        },
      });
      break;
    }
    case 11: g.alive = true; break;
    case 1: gwSend(g, { op: 1, d: g.seq }); break;
    case 7: case 9: try { g.ws.close(4000); } catch { /* ignore */ } break;
    case 0: dispatch(g, msg.t, msg.d); break;
    default:
  }
}

function onGatewayClose(g, code) {
  clearInterval(g.hb);
  if (g.closed) return;
  if (code === 4014 && g.members) {
    g.members = false;
    pushEvent('system', 'Server Members Intent is off in the Developer Portal. Continuing without it.');
    return openGateway(g);
  }
  if (code === 4004) {
    setGateway('error', 'Discord rejected the token. Reconnect with a fresh one.');
    return;
  }
  if (code === 4013 || code === 4014) {
    setGateway('error', 'Discord rejected the gateway intents. Check the Bot page in the Developer Portal.');
    return;
  }
  g.retry += 1;
  setGateway('connecting', 'Reconnecting to Discord…');
  g.retryTimer = setTimeout(() => openGateway(g), Math.min(30000, 1000 * 2 ** g.retry));
}

function dispatch(g, type, d) {
  switch (type) {
    case 'READY':
      g.retry = 0;
      setGateway('online', g.members ? '' : 'Running without the Server Members Intent: joins and leaves won’t show in Activity.');
      pushEvent('system', `Gateway online (${d.guilds ? d.guilds.length : 0} servers)`);
      break;
    case 'GUILD_MEMBER_ADD':
      pushEvent('join', `${d.user.username} joined`, d.guild_id);
      custom.welcome(d.guild_id, d.user).catch((e) => console.error('welcome error:', e.message));
      break;
    case 'GUILD_MEMBER_REMOVE':
      pushEvent('leave', `${d.user.username} left`, d.guild_id);
      break;
    case 'GUILD_BAN_ADD':
      pushEvent('ban', `${d.user.username} was banned`, d.guild_id);
      break;
    case 'GUILD_BAN_REMOVE':
      pushEvent('unban', `${d.user.username} was unbanned`, d.guild_id);
      break;
    case 'INTERACTION_CREATE':
      handleInteraction(d).catch((e) => console.error('interaction error:', e.message));
      break;
    default:
  }
}

// ---------------------------------------------------------------- moderation actions (shared by dashboard and slash commands)
async function kickMember(gid, uid, reason) {
  await discord('DELETE', `/guilds/${gid}/members/${uid}`, { reason });
}
async function banMember(gid, uid, reason, deleteSeconds = 0) {
  await discord('PUT', `/guilds/${gid}/bans/${uid}`, {
    body: { delete_message_seconds: clamp(Math.floor(deleteSeconds), 0, 604800) },
    reason,
  });
}
async function unbanMember(gid, uid, reason) {
  await discord('DELETE', `/guilds/${gid}/bans/${uid}`, { reason });
}
async function timeoutMember(gid, uid, minutes, reason) {
  const until = minutes > 0 ? new Date(Date.now() + clamp(minutes, 1, 40320) * 60000).toISOString() : null;
  await discord('PATCH', `/guilds/${gid}/members/${uid}`, { body: { communication_disabled_until: until }, reason });
  return until;
}
async function purgeMessages(channelId, count) {
  const n = clamp(Math.floor(count) || 1, 1, 100);
  const msgs = await discord('GET', `/channels/${channelId}/messages?limit=${n}`);
  const cutoff = Date.now() - 14 * 86400000 + 60000; // bulk delete only works under 14 days old
  const ids = msgs.filter((m) => snowflakeTime(m.id) > cutoff).map((m) => m.id);
  if (ids.length === 1) await discord('DELETE', `/channels/${channelId}/messages/${ids[0]}`);
  else if (ids.length >= 2) await discord('POST', `/channels/${channelId}/messages/bulk-delete`, { body: { messages: ids } });
  return { deleted: ids.length, skipped: msgs.length - ids.length };
}

// ---------------------------------------------------------------- slash commands
const PERM = {
  administrator: 1n << 3n,
  kick: 1n << 1n,
  ban: 1n << 2n,
  manageMessages: 1n << 13n,
  timeout: 1n << 40n,
};
const userOpt = (description) => ({ type: 6, name: 'user', description, required: true });
const reasonOpt = { type: 3, name: 'reason', description: 'Shown in the audit log', max_length: 400 };

const MOD_COMMANDS = [
  { name: 'kick', description: 'Remove a member. They can rejoin with an invite.', default_member_permissions: PERM.kick.toString(), contexts: [0], options: [userOpt('Who to kick'), reasonOpt] },
  { name: 'ban', description: 'Ban a member from the server.', default_member_permissions: PERM.ban.toString(), contexts: [0],
    options: [userOpt('Who to ban'), reasonOpt, { type: 4, name: 'delete_days', description: 'Delete their messages from the last N days (0 to 7)', min_value: 0, max_value: 7 }] },
  { name: 'unban', description: 'Lift a ban.', default_member_permissions: PERM.ban.toString(), contexts: [0], options: [userOpt('Who to unban'), reasonOpt] },
  { name: 'timeout', description: 'Mute a member for a while. Use 0 minutes to lift it.', default_member_permissions: PERM.timeout.toString(), contexts: [0],
    options: [userOpt('Who to time out'), { type: 4, name: 'minutes', description: 'How long (0 lifts the timeout, max 40320)', required: true, min_value: 0, max_value: 40320 }, reasonOpt] },
  { name: 'purge', description: 'Delete recent messages in this channel.', default_member_permissions: PERM.manageMessages.toString(), contexts: [0],
    options: [{ type: 4, name: 'amount', description: 'How many recent messages (1 to 100)', required: true, min_value: 1, max_value: 100 }] },
];
const COMMANDS = [...MOD_COMMANDS, ...custom.commands];
const COMMAND_NEEDS = { kick: PERM.kick, ban: PERM.ban, unban: PERM.ban, timeout: PERM.timeout, purge: PERM.manageMessages };
const COMMAND_LABELS = {
  kick: 'Kick Members', ban: 'Ban Members', unban: 'Ban Members', timeout: 'Timeout Members', purge: 'Manage Messages',
  ...custom.labels,
};

async function handleInteraction(i) {
  if (!i.guild_id || !i.data) return;
  // type 3 = button/select component, type 5 = modal submit
  if (i.type === 3 || i.type === 5) {
    if (String(i.data.custom_id || '').startsWith('Mystical Essence:')) await custom.handleComponent(i);
    return;
  }
  if (i.type !== 2) return;
  if (custom.names.has(i.data.name)) {
    await custom.handleCommand(i);
    return;
  }
  if (!COMMAND_NEEDS[i.data.name]) return;
  const name = i.data.name;
  const opt = Object.fromEntries((i.data.options || []).map((o) => [o.name, o.value]));
  const invoker = (i.member && i.member.user) || { id: '0', username: 'someone' };
  const perms = BigInt((i.member && i.member.permissions) || '0');
  const allowed = (perms & PERM.administrator) !== 0n || (perms & COMMAND_NEEDS[name]) !== 0n;

  // Acknowledge within Discord's 3 second window, then edit the reply when done.
  await discord('POST', `/interactions/${i.id}/${i.token}/callback`, { body: { type: 5, data: { flags: 64 } } }).catch(() => {});
  const finish = (content) =>
    discord('PATCH', `/webhooks/${state.appId}/${i.token}/messages/@original`, { body: { content } }).catch(() => {});

  if (!allowed) return finish('You don’t have permission to use this command.');

  const target = opt.user;
  const targetName = (i.data.resolved && i.data.resolved.users && i.data.resolved.users[target] && i.data.resolved.users[target].username) || target;
  const reason = `${cleanText(opt.reason || 'No reason given', 380)} (by ${invoker.username})`;

  try {
    if (target && target === invoker.id) return finish('You can’t use that on yourself.');
    if (target && state.bot && target === state.bot.id) return finish('Nice try. The bot won’t moderate itself.');
    let msg;
    switch (name) {
      case 'kick':
        await kickMember(i.guild_id, target, reason);
        msg = `Kicked ${targetName}.`;
        break;
      case 'ban':
        await banMember(i.guild_id, target, reason, (opt.delete_days || 0) * 86400);
        msg = `Banned ${targetName}.`;
        break;
      case 'unban':
        await unbanMember(i.guild_id, target, reason);
        msg = `Unbanned ${targetName}.`;
        break;
      case 'timeout': {
        await timeoutMember(i.guild_id, target, opt.minutes, reason);
        msg = opt.minutes > 0 ? `Timed out ${targetName} for ${opt.minutes} min.` : `Lifted the timeout on ${targetName}.`;
        break;
      }
      case 'purge': {
        const r = await purgeMessages(i.channel_id, opt.amount);
        msg = `Deleted ${r.deleted} message${r.deleted === 1 ? '' : 's'}.` + (r.skipped ? ` ${r.skipped} older than 14 days were skipped.` : '');
        break;
      }
    }
    pushEvent('command', `${invoker.username} used /${name}${target ? ` on ${targetName}` : ''}`, i.guild_id);
    await finish(msg);
  } catch (e) {
    await finish(`Couldn’t do that. ${e.message}`);
  }
}

// ---------------------------------------------------------------- routes
const routes = [];
function route(method, pattern, handler, { auth = true } = {}) {
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');
  routes.push({ method, re, handler, auth });
}

const avatarUrl = (user) =>
  user.avatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`
    : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
const iconUrl = (g) => (g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : null);

// public password display
route('GET', '/api/pubpass', () => ({ password: 'yeriwebsite123' }), { auth: false });

// session
route('GET', '/api/session', ({ authed }) => ({ authed }), { auth: false });

route('POST', '/api/login', ({ body, ip, res, req }) => {
  const rec = loginFails.get(ip);
  if (rec && rec.until > Date.now()) throw new HttpError(429, 'Too many wrong passwords. Wait a few minutes and try again.');
  if (!safeEqual(body.password || '', ADMIN_PASSWORD)) {
    const n = (rec ? rec.n : 0) + 1;
    loginFails.set(ip, { n, until: n >= 5 ? Date.now() + 10 * 60000 : 0 });
    throw new HttpError(403, 'Wrong password.');
  }
  loginFails.delete(ip);
  const sid = crypto.randomBytes(24).toString('base64url');
  sessions.set(sid, Date.now() + 12 * 3600000);
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? '; Secure' : ''}`);
  return { ok: true };
}, { auth: false });

route('POST', '/api/logout', ({ sid, res }) => {
  sessions.delete(sid);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  return { ok: true };
});

// bot connection
route('GET', '/api/status', () => ({
  connected: Boolean(state.token),
  bot: state.bot,
  botAvatar: state.bot ? avatarUrl({ id: state.bot.id, avatar: state.bot.avatar }) : null,
  gateway: state.gateway,
  membersIntent: state.membersIntent,
  invite: inviteUrl(),
}));

route('POST', '/api/connect', async ({ body }) => {
  await connectBot(body.token);
  return { ok: true };
});

route('POST', '/api/disconnect', () => {
  disconnectBot();
  return { ok: true };
});

// live activity
route('GET', '/api/events', ({ req, res }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`retry: 3000\n\n`);
  res.write(`event: backlog\ndata: ${JSON.stringify(events)}\n\n`);
  sseClients.add(res);
  const ping = setInterval(() => res.write(': keep-alive\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
  return STREAM;
});
const STREAM = Symbol('stream');

// servers
route('GET', '/api/guilds', async () => {
  const list = await discord('GET', '/users/@me/guilds?limit=200&with_counts=true');
  return list.map((g) => ({ id: g.id, name: g.name, icon: iconUrl(g), members: g.approximate_member_count || null }));
});

route('GET', '/api/guilds/:gid', async ({ params }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const [g, channels, botMember] = await Promise.all([
    discord('GET', `/guilds/${gid}?with_counts=true`),
    discord('GET', `/guilds/${gid}/channels`),
    discord('GET', `/guilds/${gid}/members/${state.bot.id}`).catch(() => null),
  ]);
  const posOf = new Map(g.roles.map((r) => [r.id, r.position]));
  const botPosition = botMember ? Math.max(0, ...botMember.roles.map((r) => posOf.get(r) || 0)) : null;
  return {
    id: g.id,
    name: g.name,
    icon: iconUrl(g),
    ownerId: g.owner_id,
    members: g.approximate_member_count || null,
    online: g.approximate_presence_count || null,
    botPosition,
    roles: g.roles.filter((r) => r.name !== '@everyone').map((r) => ({ id: r.id, name: r.name, color: r.color, position: r.position })),
    channels: channels
      .filter((c) => c.type === 0 || c.type === 5)
      .sort((a, b) => a.position - b.position)
      .map((c) => ({ id: c.id, name: c.name })),
    categories: channels
      .filter((c) => c.type === 4)
      .sort((a, b) => a.position - b.position)
      .map((c) => ({ id: c.id, name: c.name })),
  };
});

// members
function mapMember(m) {
  const u = m.user;
  return {
    id: u.id,
    username: u.username,
    name: m.nick || u.global_name || u.username,
    avatar: avatarUrl(u),
    bot: Boolean(u.bot),
    roles: m.roles,
    joinedAt: m.joined_at,
    timeoutUntil: m.communication_disabled_until && new Date(m.communication_disabled_until) > new Date() ? m.communication_disabled_until : null,
  };
}

route('GET', '/api/guilds/:gid/members', async ({ params, query }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const q = cleanText(query.get('q') || '', 80).trim();
  try {
    const list = q
      ? await discord('GET', `/guilds/${gid}/members/search?query=${encodeURIComponent(q)}&limit=50`)
      : await discord('GET', `/guilds/${gid}/members?limit=100`);
    return list.map(mapMember).sort((a, b) => new Date(b.joinedAt) - new Date(a.joinedAt));
  } catch (e) {
    if (!state.membersIntent && (e.status === 403 || e.status === 400)) {
      throw new HttpError(403, 'Discord won’t list members until Server Members Intent is on. Turn it on in the Developer Portal (Bot page), then reconnect.');
    }
    throw e;
  }
});

function reasonFrom(body) {
  return cleanText(body.reason || 'No reason given', 400) + ' (via Mystical Essence)';
}
const labelFrom = (body, fallback) => cleanText(body.label || fallback, 80);

route('POST', '/api/guilds/:gid/kick', async ({ params, body }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const uid = snowflake(body.userId, 'User ID');
  await kickMember(gid, uid, reasonFrom(body));
  pushEvent('action', `Kicked ${labelFrom(body, uid)}`, gid);
  return { ok: true };
});

route('POST', '/api/guilds/:gid/ban', async ({ params, body }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const uid = snowflake(body.userId, 'User ID');
  await banMember(gid, uid, reasonFrom(body), (Number(body.deleteHours) || 0) * 3600);
  pushEvent('action', `Banned ${labelFrom(body, uid)}`, gid);
  return { ok: true };
});

route('POST', '/api/guilds/:gid/unban', async ({ params, body }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const uid = snowflake(body.userId, 'User ID');
  await unbanMember(gid, uid, reasonFrom(body));
  pushEvent('action', `Unbanned ${labelFrom(body, uid)}`, gid);
  return { ok: true };
});

route('POST', '/api/guilds/:gid/timeout', async ({ params, body }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const uid = snowflake(body.userId, 'User ID');
  const minutes = clamp(Math.floor(Number(body.minutes)) || 0, 0, 40320);
  const until = await timeoutMember(gid, uid, minutes, reasonFrom(body));
  pushEvent('action', minutes ? `Timed out ${labelFrom(body, uid)} for ${minutes} min` : `Lifted timeout on ${labelFrom(body, uid)}`, gid);
  return { ok: true, until };
});

route('GET', '/api/guilds/:gid/bans', async ({ params }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const list = await discord('GET', `/guilds/${gid}/bans?limit=200`);
  return list.map((b) => ({ id: b.user.id, username: b.user.username, avatar: avatarUrl(b.user), reason: b.reason || null }));
});

// messages
route('GET', '/api/channels/:cid/messages', async ({ params }) => {
  const cid = snowflake(params.cid, 'Channel ID');
  const list = await discord('GET', `/channels/${cid}/messages?limit=40`);
  return list.reverse().map((m) => ({
    id: m.id,
    author: m.author.global_name || m.author.username,
    bot: Boolean(m.author.bot),
    avatar: avatarUrl(m.author),
    content: m.content || '',
    // First attachment image URL
    imageUrl: (m.attachments && m.attachments[0] && m.attachments[0].url) || null,
    // Embed image (e.g. image embeds we sent)
    embedImageUrl: (m.embeds && m.embeds[0] && m.embeds[0].image && m.embeds[0].image.url) || null,
    // Embed title + description for display
    embedTitle: (m.embeds && m.embeds[0] && m.embeds[0].title) || null,
    embedDesc: (m.embeds && m.embeds[0] && m.embeds[0].description) || null,
    embedColor: (m.embeds && m.embeds[0] && m.embeds[0].color) || null,
    at: m.timestamp,
  }));
});

route('POST', '/api/channels/:cid/messages', async ({ params, body }) => {
  const cid = snowflake(params.cid, 'Channel ID');
  const content = cleanText(body.content, 2000).trim();
  const useEmbed = Boolean(body.embed);
  const rawImageUrl = String(body.imageUrl || '').trim();
  const imageUrl = /^https?:\/\/.+\..+/.test(rawImageUrl) ? rawImageUrl.slice(0, 500) : null;

  // Need at least content OR an image
  if (!content && !imageUrl) throw new HttpError(400, 'Write a message or add an image URL first.');

  let discordBody;
  if (useEmbed) {
    const hexStr = String(body.embedColor || '#f0b429').trim().replace(/^#/, '');
    const color = /^[0-9a-fA-F]{6}$/.test(hexStr) ? parseInt(hexStr, 16) : 0xf0b429;
    const title = cleanText(body.embedTitle || '', 256).trim() || null;
    const embedObj = { color };
    if (title) embedObj.title = title;
    if (content) embedObj.description = content;
    if (imageUrl) embedObj.image = { url: imageUrl };
    discordBody = {
      embeds: [embedObj],
      allowed_mentions: { parse: ['users'] },
    };
  } else {
    // Plain message — append image URL so Discord auto-previews it
    const parts = [];
    if (content) parts.push(content);
    if (imageUrl) parts.push(imageUrl);
    discordBody = { content: parts.join('\n'), allowed_mentions: { parse: ['users'] } };
  }

  await discord('POST', `/channels/${cid}/messages`, { body: discordBody });
  pushEvent('action', `Sent a ${useEmbed ? 'embed ' : ''}message from the dashboard`, null);
  return { ok: true };
});

route('POST', '/api/channels/:cid/purge', async ({ params, body }) => {
  const cid = snowflake(params.cid, 'Channel ID');
  const r = await purgeMessages(cid, Number(body.count));
  pushEvent('action', `Deleted ${r.deleted} messages`, null);
  return r;
});

// webhooks
const WEBHOOK_URL = /^https:\/\/(?:(?:canary|ptb)\.)?(?:discord|discordapp)\.com\/api\/(?:v\d+\/)?webhooks\/(\d{15,25})\/([\w-]{20,120})\/?(?:\?.*)?$/;

route('POST', '/api/webhook/send', async ({ body }) => {
  const m = WEBHOOK_URL.exec(String(body.url || '').trim());
  if (!m) throw new HttpError(400, 'That isn’t a Discord webhook URL. It should look like https://discord.com/api/webhooks/…');
  const content = cleanText(body.content, 2000).trim();
  if (!content) throw new HttpError(400, 'Write a message first.');
  const payload = { content, allowed_mentions: { parse: [] } };
  if (body.username) payload.username = cleanText(body.username, 80);
  if (body.avatarUrl && /^https:\/\//.test(body.avatarUrl)) payload.avatar_url = cleanText(body.avatarUrl, 500);
  // The URL is rebuilt from the parsed id and token, so the request always goes to Discord.
  const res = await fetch(`${API}/webhooks/${m[1]}/${m[2]}?wait=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new HttpError(res.status === 401 ? 502 : res.status, friendlyDiscordError(res.status, data));
  }
  pushEvent('action', 'Sent a message through a webhook', null);
  return { ok: true };
});

route('GET', '/api/guilds/:gid/webhooks', async ({ params }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const list = await discord('GET', `/guilds/${gid}/webhooks`);
  return list
    .filter((w) => w.type === 1)
    .map((w) => ({ id: w.id, name: w.name, channelId: w.channel_id, url: w.token ? `https://discord.com/api/webhooks/${w.id}/${w.token}` : null }));
});

route('POST', '/api/channels/:cid/webhooks', async ({ params, body }) => {
  const cid = snowflake(params.cid, 'Channel ID');
  const name = cleanText(body.name || 'Mystical Essence', 80).trim() || 'Mystical Essence';
  const w = await discord('POST', `/channels/${cid}/webhooks`, { body: { name } });
  pushEvent('action', `Created webhook ${name}`, null);
  return { id: w.id, name: w.name, channelId: w.channel_id, url: `https://discord.com/api/webhooks/${w.id}/${w.token}` };
});

route('DELETE', '/api/webhooks/:wid', async ({ params }) => {
  const wid = snowflake(params.wid, 'Webhook ID');
  await discord('DELETE', `/webhooks/${wid}`);
  pushEvent('action', 'Deleted a webhook', null);
  return { ok: true };
});

// slash commands
route('GET', '/api/guilds/:gid/commands', async ({ params }) => {
  const gid = snowflake(params.gid, 'Server ID');
  const live = await discord('GET', `/applications/${state.appId}/guilds/${gid}/commands`);
  const names = new Set(live.map((c) => c.name));
  return COMMANDS.map((c) => ({
    name: c.name,
    description: c.description,
    needs: COMMAND_LABELS[c.name] || 'Everyone',
    kind: custom.names.has(c.name) ? 'custom' : 'moderation',
    registered: names.has(c.name),
  }));
});

const CUSTOM_FEATURES = new Set(['verification', 'birthday', 'welcomer', 'reactionroles', 'ticket', 'events', 'giveaway']);

route('GET', '/api/guilds/:gid/custom', ({ params }) => custom.publicConfig(snowflake(params.gid, 'Server ID')));

route('PUT', '/api/guilds/:gid/custom/:feature', ({ params, body }) => {
  const feature = params.feature;
  if (!CUSTOM_FEATURES.has(feature)) throw new HttpError(404, 'Unknown command.');
  return custom.save(snowflake(params.gid, 'Server ID'), feature, body || {});
});

route('POST', '/api/guilds/:gid/custom/:feature/post', async ({ params, body }) => {
  const feature = params.feature;
  if (!CUSTOM_FEATURES.has(feature)) throw new HttpError(404, 'Unknown command.');
  return custom.post(snowflake(params.gid, 'Server ID'), feature, body || {});
});

route('POST', '/api/guilds/:gid/commands/register', async ({ params }) => {
  const gid = snowflake(params.gid, 'Server ID');
  await discord('PUT', `/applications/${state.appId}/guilds/${gid}/commands`, { body: COMMANDS });
  pushEvent('action', 'Added slash commands to a server', gid);
  return { ok: true };
});

route('POST', '/api/guilds/:gid/commands/clear', async ({ params }) => {
  const gid = snowflake(params.gid, 'Server ID');
  await discord('PUT', `/applications/${state.appId}/guilds/${gid}/commands`, { body: [] });
  pushEvent('action', 'Removed slash commands from a server', gid);
  return { ok: true };
});

// ---------------------------------------------------------------- http server
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https://cdn.discordapp.com data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new HttpError(413, 'Request too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Invalid JSON.')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403, SECURITY_HEADERS); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, SECURITY_HEADERS); return res.end('Not found'); }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;
  try {
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      return serveStatic(req, res, pathname);
    }

    const sid = parseCookies(req.headers.cookie).sid;
    const exp = sid && sessions.get(sid);
    const authed = Boolean(exp && exp > Date.now());
    if (sid && !authed) sessions.delete(sid);

    // Blocks cross-site form posts. Browsers can't add this header to a cross-site request without a preflight.
    if (req.method !== 'GET' && req.headers['x-dash'] !== '1') throw new HttpError(403, 'Missing request header.');

    const match = routes
      .map((r) => ({ r, m: r.method === req.method && r.re.exec(pathname) }))
      .find((x) => x.m);
    if (!match) throw new HttpError(404, 'No such endpoint.');
    if (match.r.auth && !authed) throw new HttpError(401, 'Sign in to the dashboard first.', 'dashboard_login');

    const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
    const result = await match.r.handler({
      params: match.m.groups || {},
      query: url.searchParams,
      body,
      req,
      res,
      sid,
      authed,
      ip: req.socket.remoteAddress,
    });
    if (result === STREAM) return;
    sendJson(res, 200, result === undefined ? { ok: true } : result);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message, code: e.code });
    console.error(e);
    sendJson(res, 500, { error: 'Something went wrong on the server. Check the terminal for details.' });
  }
});

if (require.main === module) server.listen(PORT, HOST, () => {
  console.log(`\n  Mystical Essence is running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    console.log('  Warning: this dashboard can ban and kick members. Only expose it behind HTTPS.');
  }
  console.log('');
  // Auto-connect from saved token so the bot stays online without the web UI open
  if (process.env.DISCORD_TOKEN) {
    connectBot(process.env.DISCORD_TOKEN)
      .then(() => console.log('  Bot connected automatically from saved token.\n'))
      .catch((e) => console.warn('  Auto-connect failed:', e.message, '\n  Paste the token in the dashboard to reconnect.\n'));
  }
});

module.exports = { handleInteraction, connectBot, state }; // exported for tests

process.on('SIGINT', () => { stopGateway(); process.exit(0); });
process.on('SIGTERM', () => { stopGateway(); process.exit(0); });
