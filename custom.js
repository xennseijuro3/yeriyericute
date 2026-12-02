'use strict';
/*
 * Customizable Mystical Essence commands. Settings live in data/store.json on the
 * machine running the server. The browser never receives the bot token.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_COLOR = '#f0b429';
const STORE = path.join(__dirname, 'data', 'store.json');

const PERM = {
  administrator: 1n << 3n,
  manageChannels: 1n << 4n,
  manageGuild: 1n << 5n,
  viewChannel: 1n << 10n,
  send: 1n << 11n,
  manageMessages: 1n << 13n,
  readHistory: 1n << 16n,
  manageRoles: 1n << 28n,
};

function blankGuild() {
  return {
    verification: {
      channelId: '', roleId: '', title: 'Verification',
      description: 'Click the button below to verify and unlock the server.',
      color: DEFAULT_COLOR, buttonLabel: 'Verify', imageUrl: '',
    },
    birthday: {
      channelId: '', title: 'Birthday',
      message: 'Happy birthday, {user}! Enjoy your day in {server}.',
      color: DEFAULT_COLOR, timezone: 'Asia/Manila',
      imageUrl: '', entries: {}, announced: {},
    },
    welcomer: {
      channelId: '', title: 'Welcome',
      description: 'Welcome {user} to {server}. You are member #{count}.',
      color: DEFAULT_COLOR, imageUrl: '',
    },
    reactionroles: {
      channelId: '', title: 'Reaction roles',
      description: 'Pick a role with the buttons below. Click again to remove it.',
      color: DEFAULT_COLOR, imageUrl: '', roles: [],
    },
    ticket: {
      channelId: '', categoryId: '', staffRoleId: '',
      title: 'Support tickets',
      description: 'Click the button to open a private ticket with the staff.',
      color: DEFAULT_COLOR, buttonLabel: 'Open ticket', imageUrl: '', open: {},
      transcriptEnabled: false, transcriptChannelId: '',
      embedEnabled: true,
      mentionEveryone: false,
      categories: [],
    },
    events: { channelId: '', color: DEFAULT_COLOR, imageUrl: '', items: [] },
    giveaway: { channelId: '', color: DEFAULT_COLOR, imageUrl: '', items: [] },
  };
}

function loadStore() {
  try {
    const raw = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    return raw && typeof raw.guilds === 'object' ? raw : { guilds: {} };
  } catch {
    return { guilds: {} };
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, STORE);
}

function mergeGuild(saved) {
  const base = blankGuild();
  const src = saved || {};
  for (const key of Object.keys(base)) {
    const extra = src[key] && typeof src[key] === 'object' ? src[key] : {};
    base[key] = { ...base[key], ...extra };
  }
  base.reactionroles.roles = Array.isArray(src.reactionroles && src.reactionroles.roles) ? src.reactionroles.roles : [];
  base.events.items = Array.isArray(src.events && src.events.items) ? src.events.items : [];
  base.giveaway.items = Array.isArray(src.giveaway && src.giveaway.items) ? src.giveaway.items : [];
  base.birthday.entries = (src.birthday && src.birthday.entries) || {};
  base.birthday.announced = (src.birthday && src.birthday.announced) || {};
  base.ticket.open = (src.ticket && src.ticket.open) || {};
  base.ticket.transcriptEnabled = Boolean(src.ticket && src.ticket.transcriptEnabled);
  base.ticket.transcriptChannelId = (src.ticket && src.ticket.transcriptChannelId) || '';
  base.ticket.embedEnabled = src.ticket && src.ticket.embedEnabled !== undefined ? Boolean(src.ticket.embedEnabled) : true;
  base.ticket.mentionEveryone = Boolean(src.ticket && src.ticket.mentionEveryone);
  base.ticket.categories = Array.isArray(src.ticket && src.ticket.categories)
    ? src.ticket.categories.map((c) => ({
        id: c.id || 'default',
        label: c.label || 'Open ticket',
        useForm: Boolean(c.useForm),
        style: Number(c.style) || 1,
      }))
    : [];
  base.verification.color = normalizeHex(base.verification.color);
  base.birthday.color = normalizeHex(base.birthday.color);
  base.welcomer.color = normalizeHex(base.welcomer.color);
  base.reactionroles.color = normalizeHex(base.reactionroles.color);
  base.ticket.color = normalizeHex(base.ticket.color);
  base.events.color = normalizeHex(base.events.color);
  base.giveaway.color = normalizeHex(base.giveaway.color);
  return base;
}

function hexToInt(hex) {
  const s = String(hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return parseInt(DEFAULT_COLOR.slice(1), 16);
  return parseInt(s, 16);
}

function normalizeHex(v) {
  return '#' + hexToInt(v).toString(16).padStart(6, '0');
}

function validBirthday(month, day) {
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(m) || !Number.isInteger(d)) return false;
  const probe = new Date(Date.UTC(2024, m - 1, d));
  return probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function isLeap(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function zoneParts(date, timeZone) {
  let zone = timeZone || 'Asia/Manila';
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'numeric', day: 'numeric', year: 'numeric' }); }
  catch { zone = 'Asia/Manila'; fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'numeric', day: 'numeric', year: 'numeric' }); }
  const map = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return { month: Number(map.month), day: Number(map.day), year: Number(map.year), zone };
}

function birthdayIsToday(entry, now) {
  if (entry.month === now.month && entry.day === now.day) return true;
  if (entry.month === 2 && entry.day === 29 && !isLeap(now.year) && now.month === 2 && now.day === 28) return true;
  return false;
}

function fillTemplate(template, { user, server, count }) {
  return String(template || '')
    .replaceAll('{user}', user ? `<@${user.id}>` : 'someone')
    .replaceAll('{username}', (user && user.username) || 'someone')
    .replaceAll('{server}', server || 'the server')
    .replaceAll('{count}', count == null ? '?' : String(count));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function createCustom(ctx) {
  const { discord, HttpError, cleanText, pushEvent, getState } = ctx;
  const store = loadStore();
  let timer = null;
  let giveawayBusy = false;
  let lastBirthdayHour = '';

  function guild(gid) {
    if (!store.guilds[gid]) store.guilds[gid] = blankGuild();
    store.guilds[gid] = mergeGuild(store.guilds[gid]);
    return store.guilds[gid];
  }

  function persist() { saveStore(store); }

  function optionalId(v, label) {
    const s = String(v || '').trim();
    if (!s) return '';
    if (!/^\d{15,25}$/.test(s)) throw new HttpError(400, `${label} must be a Discord ID.`);
    return s;
  }

  function text(v, max, fallback) {
    const s = cleanText(v, max).trim();
    return s || fallback;
  }

  const commands = [
    {
      name: 'customize', description: 'Show all Mystical Essence features and their setup status.', default_member_permissions: PERM.manageGuild.toString(), contexts: [0],
    },
    { name: 'verification', description: 'Post the verification panel.', default_member_permissions: PERM.manageRoles.toString(), contexts: [0] },
    { name: 'birthday', description: 'Set or view your birthday.', contexts: [0], options: [
      { type: 1, name: 'set', description: 'Save your birthday', options: [
        { type: 4, name: 'month', description: 'Month, from 1 to 12', required: true, min_value: 1, max_value: 12 },
        { type: 4, name: 'day', description: 'Day of the month', required: true, min_value: 1, max_value: 31 },
      ] },
      { type: 1, name: 'view', description: 'Show the birthday you saved' },
    ] },
    { name: 'welcomer', description: 'Send a sample of the welcome embed.', default_member_permissions: PERM.manageGuild.toString(), contexts: [0] },
    { name: 'reactionroles', description: 'Post the reaction-role panel.', default_member_permissions: PERM.manageRoles.toString(), contexts: [0] },
    { name: 'ticket', description: 'Post the ticket panel.', default_member_permissions: PERM.manageChannels.toString(), contexts: [0] },
    { name: 'events', description: 'Create an event members can mark interested in.', default_member_permissions: PERM.manageGuild.toString(), contexts: [0], options: [
      { type: 1, name: 'create', description: 'Post an event embed', options: [
        { type: 3, name: 'title', description: 'Event name', required: true, max_length: 200 },
        { type: 3, name: 'description', description: 'What the event is', required: true, max_length: 1000 },
        { type: 3, name: 'when', description: 'When it happens, for example Friday 8:00 PM', required: true, max_length: 100 },
      ] },
    ] },
    { name: 'giveaway', description: 'Start or end a giveaway.', default_member_permissions: PERM.manageGuild.toString(), contexts: [0], options: [
      { type: 1, name: 'start', description: 'Post a giveaway with an Enter button', options: [
        { type: 3, name: 'prize', description: 'What the winner gets', required: true, max_length: 200 },
        { type: 4, name: 'minutes', description: 'How long it runs (1 to 43200)', required: true, min_value: 1, max_value: 43200 },
        { type: 4, name: 'winners', description: 'How many winners (1 to 20)', required: true, min_value: 1, max_value: 20 },
      ] },
      { type: 1, name: 'end', description: 'End the active giveaway in this channel' },
    ] },
  ];

  const needs = {
    customize: PERM.manageGuild,
    verification: PERM.manageRoles,
    welcomer: PERM.manageGuild,
    reactionroles: PERM.manageRoles,
    ticket: PERM.manageChannels,
    events: PERM.manageGuild,
    giveaway: PERM.manageGuild,
  };
  const labels = {
    customize: 'Manage Server',
    verification: 'Manage Roles',
    birthday: 'Everyone',
    welcomer: 'Manage Server',
    reactionroles: 'Manage Roles',
    ticket: 'Manage Channels',
    events: 'Manage Server',
    giveaway: 'Manage Server',
  };
  const names = new Set(commands.map((c) => c.name));

  function actor(i) {
    return (i.member && i.member.user) || i.user || { id: '0', username: 'someone' };
  }

  function allowed(i, name) {
    const need = needs[name];
    if (!need) return true;
    const perms = BigInt((i.member && i.member.permissions) || '0');
    return (perms & PERM.administrator) !== 0n || (perms & need) !== 0n;
  }

  function sub(data) {
    const top = (data.options || [])[0];
    if (!top || top.type !== 1) return { name: null, opt: {} };
    return { name: top.name, opt: Object.fromEntries((top.options || []).map((o) => [o.name, o.value])) };
  }

  async function reply(i, data, ephemeral = true) {
    const payload = { ...data };
    if (ephemeral) payload.flags = 64;
    await discord('POST', `/interactions/${i.id}/${i.token}/callback`, { body: { type: 4, data: payload } });
  }

  async function defer(i, ephemeral = true) {
    await discord('POST', `/interactions/${i.id}/${i.token}/callback`, {
      body: { type: 5, data: ephemeral ? { flags: 64 } : {} },
    });
  }

  async function editReply(i, data) {
    const appId = getState().appId || i.application_id;
    await discord('PATCH', `/webhooks/${appId}/${i.token}/messages/@original`, { body: data });
  }

  function embed(title, description, color, imageUrl) {
    const e = { color: hexToInt(color) };
    if (title) e.title = cleanText(title, 256);
    if (description) e.description = cleanText(description, 4096);
    if (imageUrl && /^https?:\/\/.+/.test(imageUrl)) e.image = { url: cleanText(imageUrl, 500) };
    return e;
  }

  function buttonRows(buttons) {
    const rows = [];
    for (let i = 0; i < buttons.length && rows.length < 5; i += 5) {
      rows.push({ type: 1, components: buttons.slice(i, i + 5) });
    }
    return rows;
  }

  function btn(label, customId, style = 1) {
    return { type: 2, style, label: cleanText(label, 80) || 'Button', custom_id: customId };
  }

  async function sendPanel(channelId, message) {
    return discord('POST', `/channels/${channelId}/messages`, { body: message });
  }

  function requireChannel(id, what) {
    if (!id) throw new HttpError(400, `Pick a channel for ${what} first, then save.`);
    return id;
  }

  async function postVerification(gid) {
    const cfg = guild(gid).verification;
    requireChannel(cfg.channelId, 'verification');
    if (!cfg.roleId) throw new HttpError(400, 'Pick the role members receive when they verify.');
    const message = await sendPanel(cfg.channelId, {
      embeds: [embed(cfg.title, cfg.description, cfg.color, cfg.imageUrl)],
      components: buttonRows([btn(cfg.buttonLabel || 'Verify', 'Mystical Essence:verify', 3)]),
      allowed_mentions: { parse: [] },
    });
    pushEvent('command', 'Posted the verification panel', gid);
    return { ok: true, channelId: cfg.channelId, messageId: message.id };
  }

  async function postReactionRoles(gid) {
    const cfg = guild(gid).reactionroles;
    requireChannel(cfg.channelId, 'reaction roles');
    const roles = (cfg.roles || []).filter((r) => r.roleId && r.label);
    if (!roles.length) throw new HttpError(400, 'Add at least one role before posting.');
    const buttons = roles.slice(0, 20).map((r) => btn(r.label, `Mystical Essence:rr:${r.roleId}`, 2));
    const message = await sendPanel(cfg.channelId, {
      embeds: [embed(cfg.title, cfg.description, cfg.color, cfg.imageUrl)],
      components: buttonRows(buttons),
      allowed_mentions: { parse: [] },
    });
    pushEvent('command', 'Posted the reaction-role panel', gid);
    return { ok: true, channelId: cfg.channelId, messageId: message.id };
  }

  async function postTicket(gid) {
    const cfg = guild(gid).ticket;
    requireChannel(cfg.channelId, 'tickets');
    // Build buttons: use categories if defined, else single button
    const categories = Array.isArray(cfg.categories) && cfg.categories.length
      ? cfg.categories
      : [{ id: 'default', label: cfg.buttonLabel || 'Open ticket' }];
    const buttons = categories.slice(0, 20).map((cat) =>
      btn(cat.label, `Mystical Essence:ticket:${cat.id}`, Number(cat.style) || 1)
    );
    const payload = {
      components: buttonRows(buttons),
      allowed_mentions: cfg.mentionEveryone ? { parse: ['everyone'] } : { parse: [] },
    };
    if (cfg.mentionEveryone) {
      // Prepend @everyone to the message content
      payload.content = '@everyone';
    }
    if (cfg.embedEnabled !== false) {
      payload.embeds = [embed(cfg.title, cfg.description, cfg.color, cfg.imageUrl)];
    } else {
      // Plain message without embed
      const base = cfg.mentionEveryone ? '@everyone\n' : '';
      payload.content = `${base}**${cfg.title || 'Support tickets'}**\n${cfg.description || ''}`;
    }
    const message = await sendPanel(cfg.channelId, payload);
    pushEvent('command', 'Posted the ticket panel', gid);
    return { ok: true, channelId: cfg.channelId, messageId: message.id };
  }

  async function welcomePreview(gid, user) {
    const cfg = guild(gid).welcomer;
    requireChannel(cfg.channelId, 'the welcomer');
    const g = await discord('GET', `/guilds/${gid}?with_counts=true`).catch(() => null);
    const description = fillTemplate(cfg.description, {
      user, server: g && g.name, count: g && g.approximate_member_count,
    });
    await sendPanel(cfg.channelId, {
      embeds: [embed(cfg.title, description, cfg.color, cfg.imageUrl)],
      allowed_mentions: { parse: ['users'] },
    });
    return { ok: true };
  }

  async function createEvent(gid, { title, description, when, host }) {
    const cfg = guild(gid).events;
    requireChannel(cfg.channelId, 'events');
    const id = crypto.randomBytes(6).toString('hex');
    const item = {
      id, channelId: cfg.channelId, messageId: null,
      title: text(title, 200, 'Event'),
      description: text(description, 1000, ''),
      when: text(when, 100, 'Soon'),
      interested: [],
    };
    const message = await sendPanel(cfg.channelId, eventPayload(item, cfg.color, cfg.imageUrl));
    item.messageId = message.id;
    cfg.items.push(item);
    if (cfg.items.length > 50) cfg.items.splice(0, cfg.items.length - 50);
    persist();
    pushEvent('command', `${host || 'Someone'} posted the event ${item.title}`, gid);
    return { ok: true, id };
  }

  function eventPayload(item, color, imageUrl) {
    const n = item.interested.length;
    return {
      embeds: [embed(item.title, `${item.description}\n\n**When:** ${item.when}\n**Interested:** ${n}`, color, imageUrl)],
      components: buttonRows([btn(n ? `Interested (${n})` : 'Interested', `Mystical Essence:ev:${item.id}`, 1)]),
      allowed_mentions: { parse: [] },
    };
  }

  async function startGiveaway(gid, { prize, minutes, winners, hostId }) {
    const cfg = guild(gid).giveaway;
    requireChannel(cfg.channelId, 'giveaways');
    const id = crypto.randomBytes(6).toString('hex');
    const mins = Math.min(43200, Math.max(1, Math.floor(Number(minutes) || 1)));
    const win = Math.min(20, Math.max(1, Math.floor(Number(winners) || 1)));
    const item = {
      id, channelId: cfg.channelId, messageId: null,
      prize: text(prize, 200, 'a prize'),
      winners: win, endsAt: Date.now() + mins * 60000,
      entrants: [], ended: false, hostId: hostId || null,
    };
    const message = await sendPanel(cfg.channelId, giveawayPayload(item, cfg.color, cfg.imageUrl));
    item.messageId = message.id;
    cfg.items.push(item);
    if (cfg.items.length > 40) cfg.items.splice(0, cfg.items.length - 40);
    persist();
    pushEvent('command', `Started a giveaway for ${item.prize}`, gid);
    return { ok: true, id };
  }

  function giveawayPayload(item, color, imageUrl, disabled) {
    const unix = Math.floor(item.endsAt / 1000);
    const host = item.hostId ? `\nHosted by <@${item.hostId}>` : '';
    const ended = item.ended || disabled;
    const description = ended
      ? `This giveaway has ended.\nPrize: **${item.prize}**\nEntries: ${item.entrants.length}`
      : `Ends <t:${unix}:R> (<t:${unix}:f>)\nWinners: ${item.winners}\nEntries: ${item.entrants.length}${host}`;
    return {
      embeds: [embed(item.prize, description, color, imageUrl)],
      components: buttonRows([{ ...btn('Enter', `Mystical Essence:gw:${item.id}`, 1), disabled: !!ended }]),
      allowed_mentions: { parse: ['users'] },
    };
  }

  async function finishGiveaway(gid, item) {
    if (item.ended) return;
    item.ended = true;
    persist();
    const cfg = guild(gid).giveaway;
    const pool = item.entrants.filter((id) => id !== item.hostId);
    const picked = [];
    const bag = pool.slice();
    while (bag.length && picked.length < item.winners) {
      picked.push(bag.splice(crypto.randomInt(bag.length), 1)[0]);
    }
    const content = picked.length
      ? `Congratulations ${picked.map((id) => `<@${id}>`).join(', ')}! You won **${item.prize}**.`
      : `No one entered the giveaway for **${item.prize}**.`;
    if (item.channelId && item.messageId) {
      await discord('PATCH', `/channels/${item.channelId}/messages/${item.messageId}`, {
        body: giveawayPayload(item, cfg.color, cfg.imageUrl, true),
      }).catch(() => {});
    }
    if (item.channelId) {
      await discord('POST', `/channels/${item.channelId}/messages`, {
        body: { content, allowed_mentions: { parse: ['users'] }, message_reference: item.messageId ? { message_id: item.messageId } : undefined },
      }).catch(() => {});
    }
    pushEvent('command', `Giveaway ended: ${item.prize}`, gid);
  }

  async function endGiveawayInChannel(gid, channelId) {
    const items = guild(gid).giveaway.items.filter((g) => !g.ended && g.channelId === channelId);
    if (!items.length) throw new HttpError(400, 'There is no active giveaway in this channel.');
    items.sort((a, b) => a.endsAt - b.endsAt);
    await finishGiveaway(gid, items[0]);
    return { ok: true };
  }

  async function endGiveawayById(gid, id) {
    const item = guild(gid).giveaway.items.find((g) => g.id === id && !g.ended);
    if (!item) throw new HttpError(400, 'That giveaway has already ended.');
    await finishGiveaway(gid, item);
    return { ok: true };
  }

  async function tickGiveaways() {
    if (giveawayBusy || !getState().token) return;
    giveawayBusy = true;
    try {
      const now = Date.now();
      for (const [gid, raw] of Object.entries(store.guilds)) {
        const g = mergeGuild(raw);
        for (const item of g.giveaway.items) {
          if (!item.ended && item.endsAt <= now) await finishGiveaway(gid, item);
        }
      }
    } catch (e) {
      console.error('giveaway tick:', e.message);
    } finally {
      giveawayBusy = false;
    }
  }

  async function tickBirthdays() {
    if (!getState().token) return;
    const hour = new Date().toISOString().slice(0, 13);
    if (hour === lastBirthdayHour) return;
    lastBirthdayHour = hour;
    for (const [gid, raw] of Object.entries(store.guilds)) {
      const g = mergeGuild(raw);
      const cfg = g.birthday;
      if (!cfg.channelId) continue;
      const now = zoneParts(new Date(), cfg.timezone);
      for (const [userId, entry] of Object.entries(cfg.entries)) {
        if (!birthdayIsToday(entry, now)) continue;
        if (Number(cfg.announced[userId]) === now.year) continue;
        const info = await discord('GET', `/guilds/${gid}?with_counts=true`).catch(() => null);
        const description = fillTemplate(cfg.message, {
          user: { id: userId, username: 'member' },
          server: info && info.name,
          count: info && info.approximate_member_count,
        });
        try {
          await sendPanel(cfg.channelId, {
            embeds: [embed(cfg.title, description, cfg.color, cfg.imageUrl)],
            allowed_mentions: { parse: ['users'] },
          });
          cfg.announced[userId] = now.year;
          persist();
          pushEvent('command', `Announced a birthday`, gid);
        } catch (e) {
          console.error('birthday announce:', e.message);
        }
      }
    }
  }

  function start() {
    stop();
    timer = setInterval(() => {
      tickGiveaways();
      tickBirthdays();
    }, 20000);
    tickGiveaways();
    tickBirthdays();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  async function welcome(gid, user) {
    if (!user || user.bot || !getState().token) return;
    const cfg = guild(gid).welcomer;
    if (!cfg.channelId) return;
    const info = await discord('GET', `/guilds/${gid}?with_counts=true`).catch(() => null);
    const description = fillTemplate(cfg.description, {
      user, server: info && info.name, count: info && info.approximate_member_count,
    });
    await sendPanel(cfg.channelId, {
      embeds: [embed(cfg.title, description, cfg.color, cfg.imageUrl)],
      allowed_mentions: { parse: ['users'] },
    });
    pushEvent('join', `Welcomed ${user.username}`, gid);
  }

  function publicConfig(gid) {
    const g = guild(gid);
    return {
      verification: { ...g.verification },
      birthday: {
        channelId: g.birthday.channelId, title: g.birthday.title, message: g.birthday.message,
        color: g.birthday.color, timezone: g.birthday.timezone, imageUrl: g.birthday.imageUrl,
        entries: Object.entries(g.birthday.entries).map(([userId, e]) => ({ userId, month: e.month, day: e.day })),
      },
      welcomer: { ...g.welcomer },
      reactionroles: { ...g.reactionroles, roles: g.reactionroles.roles.slice(0, 20) },
      ticket: {
        channelId: g.ticket.channelId, categoryId: g.ticket.categoryId, staffRoleId: g.ticket.staffRoleId,
        title: g.ticket.title, description: g.ticket.description, color: g.ticket.color,
        buttonLabel: g.ticket.buttonLabel, imageUrl: g.ticket.imageUrl,
        transcriptEnabled: g.ticket.transcriptEnabled,
        transcriptChannelId: g.ticket.transcriptChannelId,
        embedEnabled: g.ticket.embedEnabled,
        mentionEveryone: g.ticket.mentionEveryone,
        categories: g.ticket.categories.map((c) => ({ id: c.id, label: c.label, useForm: Boolean(c.useForm), style: c.style || 1 })),
        openCount: Object.keys(g.ticket.open).length,
      },
      events: {
        channelId: g.events.channelId, color: g.events.color, imageUrl: g.events.imageUrl,
        items: g.events.items.slice(-10).reverse().map((e) => ({ id: e.id, title: e.title, when: e.when, interested: e.interested.length })),
      },
      giveaway: {
        channelId: g.giveaway.channelId, color: g.giveaway.color, imageUrl: g.giveaway.imageUrl,
        items: g.giveaway.items.filter((x) => !x.ended).map((x) => ({
          id: x.id, prize: x.prize, winners: x.winners, endsAt: x.endsAt, entries: x.entrants.length,
        })),
      },
    };
  }

  function save(gid, feature, body) {
    const g = guild(gid);
    const color = normalizeHex(body.color);
    const imageUrl = /^https?:\/\/.+/.test(String(body.imageUrl || '').trim()) ? cleanText(body.imageUrl, 500) : '';
    if (feature === 'verification') {
      g.verification = {
        ...g.verification,
        channelId: optionalId(body.channelId, 'Channel'),
        roleId: optionalId(body.roleId, 'Role'),
        title: text(body.title, 256, 'Verification'),
        description: text(body.description, 4096, g.verification.description),
        color, imageUrl, buttonLabel: text(body.buttonLabel, 80, 'Verify'),
      };
    } else if (feature === 'birthday') {
      g.birthday.channelId = optionalId(body.channelId, 'Channel');
      g.birthday.title = text(body.title, 256, 'Birthday');
      g.birthday.message = text(body.message, 500, g.birthday.message);
      g.birthday.color = color;
      g.birthday.imageUrl = imageUrl;
      g.birthday.timezone = text(body.timezone, 60, 'Asia/Manila');
      zoneParts(new Date(), g.birthday.timezone);
    } else if (feature === 'welcomer') {
      g.welcomer = {
        ...g.welcomer,
        channelId: optionalId(body.channelId, 'Channel'),
        title: text(body.title, 256, 'Welcome'),
        description: text(body.description, 500, g.welcomer.description),
        color, imageUrl,
      };
    } else if (feature === 'reactionroles') {
      const roles = Array.isArray(body.roles) ? body.roles : [];
      const seen = new Set();
      const clean = [];
      for (const row of roles) {
        const roleId = optionalId(row.roleId, 'Role');
        if (!roleId || seen.has(roleId)) continue;
        seen.add(roleId);
        clean.push({ roleId, label: text(row.label, 80, 'Role') });
        if (clean.length >= 20) break;
      }
      g.reactionroles.channelId = optionalId(body.channelId, 'Channel');
      g.reactionroles.title = text(body.title, 256, 'Reaction roles');
      g.reactionroles.description = text(body.description, 4096, g.reactionroles.description);
      g.reactionroles.color = color;
      g.reactionroles.imageUrl = imageUrl;
      g.reactionroles.roles = clean;
    } else if (feature === 'ticket') {
      g.ticket.channelId = optionalId(body.channelId, 'Channel');
      g.ticket.categoryId = optionalId(body.categoryId, 'Category');
      g.ticket.staffRoleId = optionalId(body.staffRoleId, 'Staff role');
      g.ticket.title = text(body.title, 256, 'Support tickets');
      g.ticket.description = text(body.description, 4096, g.ticket.description);
      g.ticket.color = color;
      g.ticket.imageUrl = imageUrl;
      g.ticket.buttonLabel = text(body.buttonLabel, 80, 'Open ticket');
      g.ticket.transcriptEnabled = Boolean(body.transcriptEnabled);
      g.ticket.transcriptChannelId = optionalId(body.transcriptChannelId, 'Transcript channel');
      g.ticket.embedEnabled = body.embedEnabled !== false;
      g.ticket.mentionEveryone = Boolean(body.mentionEveryone);
      // categories: [{id, label, useForm, style}]
      const rawCats = Array.isArray(body.categories) ? body.categories : [];
      const seenCats = new Set();
      const cleanCats = [];
      for (const cat of rawCats) {
        const catId = String(cat.id || '').trim().replace(/[^a-z0-9_-]/gi, '').slice(0, 30) || 'cat';
        if (seenCats.has(catId)) continue;
        seenCats.add(catId);
        const style = [1, 2, 3, 4].includes(Number(cat.style)) ? Number(cat.style) : 1;
        cleanCats.push({ id: catId, label: text(cat.label, 80, catId), useForm: Boolean(cat.useForm), style });
        if (cleanCats.length >= 20) break;
      }
      g.ticket.categories = cleanCats;
    } else if (feature === 'events') {
      g.events.channelId = optionalId(body.channelId, 'Channel');
      g.events.color = color;
      g.events.imageUrl = imageUrl;
    } else if (feature === 'giveaway') {
      g.giveaway.channelId = optionalId(body.channelId, 'Channel');
      g.giveaway.color = color;
      g.giveaway.imageUrl = imageUrl;
    } else {
      throw new HttpError(400, 'Unknown command.');
    }
    persist();
    return publicConfig(gid);
  }

  async function post(gid, feature, body) {
    if (feature === 'verification') return postVerification(gid);
    if (feature === 'reactionroles') return postReactionRoles(gid);
    if (feature === 'ticket') return postTicket(gid);
    if (feature === 'welcomer') return welcomePreview(gid, { id: getState().bot.id, username: getState().bot.username });
    if (feature === 'events') return createEvent(gid, body || {});
    if (feature === 'giveaway' && body && body.action === 'end') return endGiveawayById(gid, String(body.id || ''));
    if (feature === 'giveaway') return startGiveaway(gid, body || {});
    throw new HttpError(400, 'That command has nothing to post.');
  }

  async function handleCommand(i) {
    const name = i.data.name;
    const who = actor(i);
    if (!allowed(i, name)) {
      await reply(i, { content: 'You don’t have permission to use this command.' });
      return;
    }
    const { name: subName, opt } = sub(i.data);
    try {
      if (name === 'customize') {
        const g = guild(i.guild_id);
        const lines = [
          `\`/verification\`  ${g.verification.channelId ? '\u2705 channel set' : '\u274c no channel'} | role: ${g.verification.roleId ? '\u2705' : '\u274c'}`,
          `\`/birthday\`      ${g.birthday.channelId ? '\u2705 channel set' : '\u274c no channel'} | timezone: ${g.birthday.timezone}`,
          `\`/welcomer\`      ${g.welcomer.channelId ? '\u2705 channel set' : '\u274c no channel'}`,
          `\`/reactionroles\` ${g.reactionroles.channelId ? '\u2705 channel set' : '\u274c no channel'} | roles: ${g.reactionroles.roles.length}`,
          `\`/ticket\`        ${g.ticket.channelId ? '\u2705 channel set' : '\u274c no channel'} | open: ${Object.keys(g.ticket.open).length}`,
          `\`/events\`        ${g.events.channelId ? '\u2705 channel set' : '\u274c no channel'}`,
          `\`/giveaway\`      ${g.giveaway.channelId ? '\u2705 channel set' : '\u274c no channel'} | active: ${g.giveaway.items.filter((x) => !x.ended).length}`,
        ];
        await reply(i, {
          embeds: [{
            color: hexToInt(DEFAULT_COLOR),
            title: 'Mystical Essence \u2014 Feature Overview',
            description: lines.join('\n'),
            footer: { text: 'Configure each feature on the Custom tab in the Mystical Essence dashboard.' },
          }],
        }, false);
        return;
      }

      if (name === 'birthday') {
        const book = guild(i.guild_id).birthday;
        if (subName === 'view') {
          const entry = book.entries[who.id];
          await reply(i, { content: entry ? `Your birthday is ${MONTHS[entry.month - 1]} ${entry.day}.` : 'You have not set a birthday yet. Use /birthday set.' });
          return;
        }
        if (!validBirthday(opt.month, opt.day)) {
          await reply(i, { content: 'That is not a real calendar date.' });
          return;
        }
        book.entries[who.id] = { month: Number(opt.month), day: Number(opt.day) };
        persist();
        pushEvent('command', `${who.username} set their birthday`, i.guild_id);
        await reply(i, { content: `Saved. Your birthday is ${MONTHS[opt.month - 1]} ${opt.day}.` });
        return;
      }

      await defer(i, true);
      let note = 'Done.';
      if (name === 'verification') { await postVerification(i.guild_id); note = 'Posted the verification panel.'; }
      else if (name === 'welcomer') { await welcomePreview(i.guild_id, who); note = 'Sent a sample welcome.'; }
      else if (name === 'reactionroles') { await postReactionRoles(i.guild_id); note = 'Posted the reaction-role panel.'; }
      else if (name === 'ticket') { await postTicket(i.guild_id); note = 'Posted the ticket panel.'; }
      else if (name === 'events') {
        await createEvent(i.guild_id, { title: opt.title, description: opt.description, when: opt.when, host: who.username });
        note = 'Posted the event.';
      } else if (name === 'giveaway' && subName === 'end') {
        await endGiveawayInChannel(i.guild_id, i.channel_id);
        note = 'Ended the giveaway.';
      } else if (name === 'giveaway') {
        await startGiveaway(i.guild_id, { prize: opt.prize, minutes: opt.minutes, winners: opt.winners, hostId: who.id });
        note = 'Started the giveaway.';
      }
      await editReply(i, { content: note });
    } catch (e) {
      const content = e.message || 'Couldn’t do that.';
      await editReply(i, { content }).catch(() => reply(i, { content }).catch(() => {}));
    }
  }

  async function handleComponent(i) {
    const id = String(i.data.custom_id || '');
    const gid = i.guild_id;
    const who = actor(i);
    const g = guild(gid);
    try {
      if (id === 'Mystical Essence:verify') {
        const roleId = g.verification.roleId;
        if (!roleId) { await reply(i, { content: 'Verification is not set up yet.' }); return; }
        if ((i.member.roles || []).includes(roleId)) { await reply(i, { content: 'You are already verified.' }); return; }
        await discord('PUT', `/guilds/${gid}/members/${who.id}/roles/${roleId}`);
        pushEvent('command', `${who.username} verified`, gid);
        await reply(i, { content: 'You are verified.' });
        return;
      }
      if (id.startsWith('Mystical Essence:rr:')) {
        const roleId = id.slice('Mystical Essence:rr:'.length);
        const has = (i.member.roles || []).includes(roleId);
        if (has) await discord('DELETE', `/guilds/${gid}/members/${who.id}/roles/${roleId}`);
        else await discord('PUT', `/guilds/${gid}/members/${who.id}/roles/${roleId}`);
        await reply(i, { content: has ? 'Removed that role.' : 'Added that role.' });
        return;
      }
      if (id === 'Mystical Essence:ticket' || id.startsWith('Mystical Essence:ticket:') && !id.startsWith('Mystical Essence:ticket:close') && !id.startsWith('Mystical Essence:ticket:confirm:') && !id.startsWith('Mystical Essence:ticket:modal:')) {
        // Determine which category was clicked
        const catId = id === 'Mystical Essence:ticket' ? 'default' : id.slice('Mystical Essence:ticket:'.length);
        const existing = Object.entries(g.ticket.open).find(([, t]) => t.userId === who.id);
        if (existing) { await reply(i, { content: `You already have an open ticket: <#${existing[0]}>` }); return; }

        const catEntry = Array.isArray(g.ticket.categories) && g.ticket.categories.find((c) => c.id === catId);

        // For categories that have a form (order-like), show a modal
        // Modal: type 9 response with components (text inputs)
        const isOrderType = catEntry && catEntry.useForm;
        if (isOrderType) {
          // Send modal
          await discord('POST', `/interactions/${i.id}/${i.token}/callback`, {
            body: {
              type: 9,
              data: {
                custom_id: `Mystical Essence:ticket:modal:${catId}`,
                title: `${catEntry.label} — Fill in details`,
                components: [
                  { type: 1, components: [{ type: 4, custom_id: 'item', label: 'Item / Package', style: 1, placeholder: 'e.g. bot package', required: true, max_length: 100 }] },
                  { type: 1, components: [{ type: 4, custom_id: 'qty', label: 'Quantity', style: 1, placeholder: 'e.g. 1', required: true, max_length: 20 }] },
                  { type: 1, components: [{ type: 4, custom_id: 'price', label: 'Price / Budget', style: 1, placeholder: 'e.g. ₱00.00', required: true, max_length: 50 }] },
                  { type: 1, components: [{ type: 4, custom_id: 'payment', label: 'Payment method', style: 1, placeholder: 'e.g. robux, gcash', required: true, max_length: 50 }] },
                  { type: 1, components: [{ type: 4, custom_id: 'notes', label: 'Notes', style: 2, placeholder: 'none', required: false, max_length: 300 }] },
                ],
              },
            },
          });
          return;
        }

        await defer(i, true);
        const slug = String(who.username || 'user').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'user';
        const catLabel = catEntry ? catEntry.label.toLowerCase().replace(/[^a-z0-9]/g, '') : catId === 'default' ? 'ticket' : catId;
        const allow = (PERM.viewChannel | PERM.send | PERM.readHistory).toString();
        const overwrites = [
          { id: gid, type: 0, deny: PERM.viewChannel.toString() },
          { id: who.id, type: 1, allow },
          { id: getState().bot.id, type: 1, allow: (PERM.viewChannel | PERM.send | PERM.readHistory | PERM.manageChannels | PERM.manageMessages).toString() },
        ];
        if (g.ticket.staffRoleId) overwrites.push({ id: g.ticket.staffRoleId, type: 0, allow });
        const channel = await discord('POST', `/guilds/${gid}/channels`, {
          body: {
            name: `${catLabel}-${slug}-${who.id.slice(-4)}`,
            type: 0,
            parent_id: g.ticket.categoryId || undefined,
            topic: `Ticket for ${who.id} | category: ${catId}`,
            permission_overwrites: overwrites,
          },
        });
        g.ticket.open[channel.id] = { userId: who.id, openedAt: Date.now(), categoryId: catId, categoryLabel: catLabel };
        persist();

        // Clean ticket open message — no old generic "Support Ticket" embed
        const openTitle = `🎠 ✨ . ${catEntry ? catEntry.label : 'Support'} Ticket  🤍⁺`;
        const openDesc = `> <@${who.id}> opened this ticket.\n> A staff member will be with you shortly.`;
        const ticketBtns = buttonRows([
          btn('🎫 Claim Ticket', 'Mystical Essence:ticket:claim', 2),
          btn('🔒 Close Ticket', 'Mystical Essence:ticket:close', 4),
        ]);
        if (g.ticket.embedEnabled !== false) {
          await sendPanel(channel.id, {
            embeds: [embed(openTitle, openDesc, g.ticket.color)],
            components: ticketBtns,
            allowed_mentions: { parse: ['users'] },
          });
        } else {
          await sendPanel(channel.id, {
            content: `<@${who.id}> opened a **${catEntry ? catEntry.label : 'Support'}** ticket. A staff member will be with you shortly.`,
            components: ticketBtns,
            allowed_mentions: { parse: ['users'] },
          });
        }
        await discord('POST', `/channels/${channel.id}/messages`, {
          body: { content: `<@${who.id}>`, allowed_mentions: { parse: ['users'] } },
        }).catch(() => {});
        pushEvent('command', `${who.username} opened a ${catEntry ? catEntry.label : ''} ticket`, gid);
        await editReply(i, { content: `Ticket opened: <#${channel.id}>` });
        return;
      }

      // Handle modal submission (type 5 interactions)
      // This is handled in handleInteraction above, routed here via handleComponent for Mystical Essence: prefix
      if (id.startsWith('Mystical Essence:ticket:modal:')) {
        const catId = id.slice('Mystical Essence:ticket:modal:'.length);
        const catEntry = Array.isArray(g.ticket.categories) && g.ticket.categories.find((c) => c.id === catId);
        const existing = Object.entries(g.ticket.open).find(([, t]) => t.userId === who.id);
        if (existing) {
          await discord('POST', `/interactions/${i.id}/${i.token}/callback`, { body: { type: 4, data: { content: `You already have an open ticket: <#${existing[0]}>`, flags: 64 } } });
          return;
        }
        // Extract modal fields
        const components = (i.data && i.data.components) || [];
        const getVal = (cid) => {
          for (const row of components) {
            const c = (row.components || []).find((x) => x.custom_id === cid);
            if (c) return String(c.value || '').trim();
          }
          return '';
        };
        const item = getVal('item') || 'unknown';
        const qty = getVal('qty') || '1';
        const price = getVal('price') || '—';
        const payment = getVal('payment') || '—';
        const notes = getVal('notes') || 'none';

        // Acknowledge modal
        await discord('POST', `/interactions/${i.id}/${i.token}/callback`, { body: { type: 6 } });

        const slug = String(who.username || 'user').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'user';
        const catLabel = catEntry ? catEntry.label.toLowerCase().replace(/[^a-z0-9]/g, '') : catId;
        const allow = (PERM.viewChannel | PERM.send | PERM.readHistory).toString();
        const overwrites = [
          { id: gid, type: 0, deny: PERM.viewChannel.toString() },
          { id: who.id, type: 1, allow },
          { id: getState().bot.id, type: 1, allow: (PERM.viewChannel | PERM.send | PERM.readHistory | PERM.manageChannels | PERM.manageMessages).toString() },
        ];
        if (g.ticket.staffRoleId) overwrites.push({ id: g.ticket.staffRoleId, type: 0, allow });
        const channel = await discord('POST', `/guilds/${gid}/channels`, {
          body: {
            name: `${catLabel}-${slug}-${who.id.slice(-4)}`,
            type: 0,
            parent_id: g.ticket.categoryId || undefined,
            topic: `Ticket for ${who.id} | category: ${catId}`,
            permission_overwrites: overwrites,
          },
        });
        g.ticket.open[channel.id] = { userId: who.id, openedAt: Date.now(), categoryId: catId, categoryLabel: catLabel, orderData: { item, qty, price, payment, notes } };
        persist();

        // Order Confirmation embed — exact style from the screenshot
        const confirmTitle = `🎠 ✨ . ${catEntry ? catEntry.label : 'Order'} Confirmation  🤍⁺`;
        const confirmDesc = [
          `\`{ ${qty} } 🧸 ${item}\``,
          `₱${price}  ｡ ${payment}`,
          `🐾 **notes:** ${notes}`,
        ].join('\n');
        const confirmBtns = buttonRows([
          btn('🐾 yes, proceed', 'Mystical Essence:ticket:confirm:yes', 2),
          btn('🎫 Claim Ticket', 'Mystical Essence:ticket:claim', 1),
          btn('🔒 Close Ticket', 'Mystical Essence:ticket:close', 4),
        ]);

        if (g.ticket.embedEnabled !== false) {
          await sendPanel(channel.id, {
            embeds: [embed(confirmTitle, confirmDesc, g.ticket.color)],
            components: confirmBtns,
            allowed_mentions: { parse: ['users'] },
          });
        } else {
          await sendPanel(channel.id, {
            content: `**${confirmTitle}**\n${confirmDesc}`,
            components: confirmBtns,
            allowed_mentions: { parse: ['users'] },
          });
        }
        // Ping user
        await discord('POST', `/channels/${channel.id}/messages`, {
          body: { content: `<@${who.id}>`, allowed_mentions: { parse: ['users'] } },
        }).catch(() => {});

        pushEvent('command', `${who.username} opened a ${catEntry ? catEntry.label : ''} ticket`, gid);
        return;
      }

      if (id.startsWith('Mystical Essence:ticket:confirm:')) {
        // Staff or user clicked "yes, proceed" — just acknowledge
        await reply(i, { content: `✅ Confirmed by **${who.username}**. Staff will be with you shortly.` });
        // Notify in channel
        if (g.ticket.staffRoleId) {
          await discord('POST', `/channels/${i.channel_id}/messages`, {
            body: { content: `<@&${g.ticket.staffRoleId}> — ticket confirmed by <@${who.id}>`, allowed_mentions: { parse: ['roles', 'users'] } },
          }).catch(() => {});
        }
        return;
      }
      if (id === 'Mystical Essence:ticket:claim') {
        const perms = BigInt((i.member && i.member.permissions) || '0');
        const isStaff = (g.ticket.staffRoleId && (i.member.roles || []).includes(g.ticket.staffRoleId))
          || (perms & PERM.administrator) !== 0n
          || (perms & PERM.manageChannels) !== 0n;
        if (!isStaff) { await reply(i, { content: 'Only staff members can claim a ticket.' }); return; }
        const open = g.ticket.open[i.channel_id];
        if (open && open.claimedBy) {
          await reply(i, { content: `This ticket is already claimed by <@${open.claimedBy}>.` });
          return;
        }
        if (open) { open.claimedBy = who.id; persist(); }
        // Give claimer explicit view permission
        const allow = (PERM.viewChannel | PERM.send | PERM.readHistory).toString();
        await discord('PUT', `/channels/${i.channel_id}/permissions/${who.id}`, {
          body: { type: 1, allow, deny: '0' },
        }).catch(() => {});
        await reply(i, { content: `🎫 Ticket claimed by **${who.username}**.` });
        await discord('POST', `/channels/${i.channel_id}/messages`, {
          body: { content: `🎫 This ticket has been claimed by <@${who.id}>.`, allowed_mentions: { parse: ['users'] } },
        }).catch(() => {});
        pushEvent('command', `${who.username} claimed a ticket`, gid);
        return;
      }
      if (id === 'Mystical Essence:ticket:close') {
        const open = g.ticket.open[i.channel_id];
        const perms = BigInt((i.member && i.member.permissions) || '0');
        const staff = g.ticket.staffRoleId && (i.member.roles || []).includes(g.ticket.staffRoleId);
        const can = (open && open.userId === who.id) || staff || (perms & PERM.administrator) !== 0n || (perms & PERM.manageChannels) !== 0n;
        if (!can) { await reply(i, { content: 'Only the person who opened it, or staff, can close this ticket.' }); return; }
        await reply(i, { content: 'Closing this ticket in 3 seconds…' });

        // Generate transcript if enabled
        if (g.ticket.transcriptEnabled && g.ticket.transcriptChannelId) {
          try {
            const msgs = await discord('GET', `/channels/${i.channel_id}/messages?limit=100`).catch(() => []);
            if (msgs && msgs.length) {
              const sorted = msgs.slice().reverse();
              const lines = sorted.map((m) => {
                const ts = new Date(m.timestamp).toLocaleString('en-PH', { timeZone: 'Asia/Manila' });
                const content = m.content || (m.attachments && m.attachments.length ? '[attachment]' : m.embeds && m.embeds.length ? '[embed]' : '[no content]');
                return `[${ts}] ${m.author.username}: ${content}`;
              });
              const header = [
                `=== TICKET TRANSCRIPT ===`,
                `Channel: ${i.channel_id}`,
                `Opened by: ${open ? open.userId : 'unknown'}`,
                `Category: ${open && open.categoryLabel || 'general'}`,
                `Opened at: ${open ? new Date(open.openedAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : 'unknown'}`,
                `Closed by: ${who.username} (${who.id})`,
                `Closed at: ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`,
                `Total messages: ${lines.length}`,
                `=========================`,
                '',
                ...lines,
              ];
              const content = header.join('\n');
              // Send as a file attachment
              const boundary = '----FormBoundary' + crypto.randomBytes(8).toString('hex');
              const fileContent = Buffer.from(content, 'utf8');
              const channelName = `${open && open.categoryLabel || 'ticket'}-${i.channel_id.slice(-6)}`;
              const filename = `transcript-${channelName}.txt`;
              // Build multipart/form-data manually
              const parts = [
                `--${boundary}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n`,
                JSON.stringify({
                  content: `📋 **Ticket Transcript** — <#${i.channel_id}>\nCategory: **${open && open.categoryLabel || 'general'}** | Opened by: <@${open ? open.userId : '?'}> | Closed by: **${who.username}**`,
                  allowed_mentions: { parse: [] },
                }),
                `\r\n--${boundary}\r\nContent-Disposition: form-data; name="files[0]"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\n`,
              ];
              const bodyParts = parts.map((p) => Buffer.from(p, 'utf8'));
              bodyParts.push(fileContent);
              bodyParts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
              const rawBody = Buffer.concat(bodyParts);
              const token = getState().token;
              await fetch(`https://discord.com/api/v10/channels/${g.ticket.transcriptChannelId}/messages`, {
                method: 'POST',
                headers: {
                  Authorization: `Bot ${token}`,
                  'User-Agent': 'DiscordBot (https://Mystical Essence.local, 1.0)',
                  'Content-Type': `multipart/form-data; boundary=${boundary}`,
                  'Content-Length': rawBody.length,
                },
                body: rawBody,
              }).catch((e) => console.error('transcript send error:', e.message));
              pushEvent('command', `Transcript saved for ticket ${i.channel_id}`, gid);
            }
          } catch (e) {
            console.error('transcript error:', e.message);
          }
        }

        delete g.ticket.open[i.channel_id];
        persist();
        await new Promise((r) => setTimeout(r, 3000));
        await discord('DELETE', `/channels/${i.channel_id}`);
        pushEvent('command', `${who.username} closed a ticket`, gid);
        return;
      }
      if (id.startsWith('Mystical Essence:ev:')) {
        const item = g.events.items.find((e) => e.id === id.slice('Mystical Essence:ev:'.length));
        if (!item) { await reply(i, { content: 'That event is no longer tracked.' }); return; }
        const idx = item.interested.indexOf(who.id);
        if (idx >= 0) item.interested.splice(idx, 1);
        else item.interested.push(who.id);
        persist();
        if (item.messageId) {
          await discord('PATCH', `/channels/${item.channelId}/messages/${item.messageId}`, { body: eventPayload(item, g.events.color) }).catch(() => {});
        }
        await reply(i, { content: idx >= 0 ? 'You are no longer marked interested.' : 'You are marked interested.' });
        return;
      }
      if (id.startsWith('Mystical Essence:gw:')) {
        const item = g.giveaway.items.find((e) => e.id === id.slice('Mystical Essence:gw:'.length));
        if (!item || item.ended) { await reply(i, { content: 'That giveaway has ended.' }); return; }
        if (item.endsAt <= Date.now()) { await reply(i, { content: 'That giveaway has ended.' }); return; }
        if (!item.entrants.includes(who.id)) item.entrants.push(who.id);
        persist();
        if (item.messageId) {
          await discord('PATCH', `/channels/${item.channelId}/messages/${item.messageId}`, { body: giveawayPayload(item, g.giveaway.color) }).catch(() => {});
        }
        await reply(i, { content: `You are entered. Entries: ${item.entrants.length}.` });
      }
    } catch (e) {
      const content = e.message || 'Couldn’t do that.';
      await editReply(i, { content }).catch(() => reply(i, { content }).catch(() => {}));
    }
  }

  return {
    commands, needs, labels, names, handleCommand, handleComponent,
    publicConfig, save, post, welcome, start, stop,
  };
}

module.exports = { createCustom, hexToInt, normalizeHex, validBirthday, fillTemplate, birthdayIsToday };
