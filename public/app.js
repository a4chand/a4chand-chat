/* A4CHAND — frontend. All data comes from the server (Postgres) on login;
   nothing important lives in localStorage — only the session token + sound pref. */
'use strict';

/* ================= state ================= */
let token = localStorage.getItem('a4chand_token') || '';
let me = null;             // my user object
let socket = null;
let chats = [], contacts = [], myGroups = [], myCommunities = [], statusFeed = [];
let activeChat = null;     // { chatId, kind: 'dm'|'group', peer?, group? }
let activeMessages = [];
let typingTimer = null;
let notifOn = localStorage.getItem('a4chand_notif') !== 'off';
let presenceMap = {}; // username -> {online, lastSeen}
let pendingMedia = null; // {file, kind, objectUrl, blob}
let chatFilter = 'all';
let selectedMsg = null;      // message selected by long-press
let replyToMsg = null;       // message being replied to
let callHistory = [];
let callLog = null;          // {peer, kind, direction, startedAt, logged}
let mutedChats = new Set(JSON.parse(localStorage.getItem('a4chand_muted') || '[]'));
let pinnedChats = new Set(JSON.parse(localStorage.getItem('a4chand_pinned') || '[]'));
let archivedChats = new Set(JSON.parse(localStorage.getItem('a4chand_archived') || '[]'));
let chatSearchQuery = '';
function isPinned(chatId) { return pinnedChats.has(chatId); }
function isArchived(chatId) { return archivedChats.has(chatId); }
let favChats = new Set(JSON.parse(localStorage.getItem('a4chand_favs') || '[]'));
let starredMsgs = JSON.parse(localStorage.getItem('a4chand_starred') || '[]');
let vnStream = null, vnRecorder = null, vnChunks = [], vnStart = 0, vnTimer = null;
const REACT_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '😎'];
function persistSet(key, set) { try { localStorage.setItem(key, JSON.stringify([...set])); } catch (e) {} }
function isFav(chatId) { return favChats.has(chatId); }
function isMuted(chatId) { return mutedChats.has(chatId); }
let lastUnread = 0;
let aiVoiceOn = false, aiRecognition = null, aiSpeaking = false; // voice call with A4CHAND AI (browser speech only)
let aiStatusCache = null; // { configured, model } from /api/ai/status — masked boolean only, never a key

/* ================= sounds (WebAudio, built-in, no files) ================= */
let audioCtx = null;
let soundEnabled = localStorage.getItem('a4chand_sound') !== 'off';
function ac() {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, dur, type, vol, when, glideTo) {
  if (!soundEnabled) return;
  const ctx = ac(); if (!ctx) return;
  const t = ctx.currentTime + (when || 0);
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
  // soft attack + gentle decay so nothing is loud or harsh
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol || 0.07, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(ctx.destination);
  o.start(t); o.stop(t + dur + 0.03);
}
function playSound(name) {
  if (!soundEnabled) return;
  try {
    if (name === 'tap') tone(660, 0.05, 'sine', 0.045);
    else if (name === 'open') { tone(520, 0.07, 'sine', 0.05); tone(780, 0.08, 'sine', 0.05, 0.06); }
    else if (name === 'send') { tone(740, 0.09, 'sine', 0.06, 0, 1180); tone(1180, 0.07, 'sine', 0.04, 0.08); }
    else if (name === 'receive') { tone(880, 0.1, 'sine', 0.055); tone(1318, 0.13, 'sine', 0.045, 0.1); }
    else if (name === 'pop') tone(980, 0.06, 'sine', 0.05, 0, 1240);
    else if (name === 'gift') { tone(660, 0.08, 'triangle', 0.07); tone(880, 0.08, 'triangle', 0.07, 0.08); tone(1320, 0.12, 'triangle', 0.07, 0.16); }
    else if (name === 'call') { tone(950, 0.12, 'sine', 0.07); tone(950, 0.12, 'sine', 0.07, 0.2); tone(950, 0.12, 'sine', 0.07, 0.4); }
    else if (name === 'success') { tone(523, 0.09, 'sine', 0.06); tone(659, 0.09, 'sine', 0.06, 0.08); tone(784, 0.15, 'sine', 0.06, 0.16); }
    else if (name === 'error') tone(220, 0.15, 'sine', 0.05);
  } catch (e) { /* audio not available */ }
}
// every tap/click plays a sound + CSS handles the animation
document.addEventListener('click', (e) => {
  if (e.target.closest('button, .tab, .list-item, .view-once-cover, input[type=checkbox]')) playSound('tap');
});
function setSoundEnabled(on) {
  soundEnabled = !!on;
  localStorage.setItem('a4chand_sound', soundEnabled ? 'on' : 'off');
  if (soundEnabled) playSound('success');
}

/* ================= helpers ================= */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const timeStr = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dateStr = (ts) => new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + timeStr(ts);
function avatarFor(u) {
  if (u && u.avatarUrl) return u.avatarUrl;
  const letter = ((u && (u.displayName || u.username)) || '?')[0].toUpperCase();
  return 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d9488"/><stop offset="1" stop-color="#0f2a3d"/></linearGradient></defs><rect width="96" height="96" rx="48" fill="url(#g)"/><text x="48" y="64" font-size="46" text-anchor="middle" fill="#fff" font-family="Arial" font-weight="bold">${letter}</text></svg>`);
}
// blue verified tick for the official admin
const tick = (u) => (u && (u.verified || u.role === 'admin')) ? ' <span class="verified-tick" title="Verified — official A4CHAND admin">✔</span>' : '';
const adminTag = (u) => (u && u.role === 'admin') ? ' <span class="admin-tag">ADMIN</span>' : '';
function displayNameOf(u, savedName) { return esc(savedName || (u && u.displayName) || (u && u.username) || 'Unknown'); }

async function api(path, opts) {
  const res = await fetch(path, {
    ...(opts || {}),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...((opts && opts.headers) || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
  return data;
}
function toast(msg, onclick) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  if (onclick) t.onclick = () => { onclick(); t.remove(); };
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 5000);
}
function showError(msg) {
  const el = $('auth-error');
  el.textContent = msg; el.classList.remove('hidden');
  playSound('error');
}
async function notify(title, body, onclick, test) {
  toast(title + ': ' + body, onclick);
  if (!notifOn && !test) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const chatId = onclick && onclick.chatId ? onclick.chatId : null;
  const opts = {
    body, icon: '/logo.svg', badge: '/logo.svg', tag: chatId || ('a4chand-' + Date.now()),
    renotify: true, vibrate: [200, 100, 200], data: { chatId, url: '/' },
    // Inline reply + mark-as-read, right from the notification (WhatsApp-style).
    actions: chatId
      ? [{ action: 'reply', title: '↩️ Reply', type: 'text', placeholder: 'Type a reply…' },
         { action: 'mark-read', title: '✅ Mark as read' }]
      : [],
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, opts);
      return;
    }
  } catch (e) { /* fall through */ }
  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'notify', title, body, chatId, tag: opts.tag, url: '/' });
  } else if (document.hidden) {
    try { const n = new Notification(title, { body, icon: '/logo.svg' }); if (onclick) n.onclick = () => { window.focus(); onclick(); n.close(); }; } catch (e) {}
  }
}
async function testNotification() {
  if (!('Notification' in window)) { toast('Browser notifications are not supported here.'); return; }
  if (Notification.permission !== 'granted') await Notification.requestPermission();
  await notify('🔔 A4CHAND — test', 'Notifications are working! Reply or mark as read right from here.', null, true);
  toast('🔔 Test notification sent — check your notification bar');
}
// Service-worker replies / mark-as-read come back here (the SW cannot call the API itself).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', async (e) => {
    const d = e.data || {};
    if (d.type === 'a4chand-mark-read' && d.chatId) {
      try { await api('/api/messages/' + encodeURIComponent(d.chatId)); await loadChats(); toast('✅ Marked as read'); }
      catch (err) { toast('❌ ' + err.message); }
    } else if (d.type === 'a4chand-reply' && d.chatId && d.text) {
      try {
        const peer = d.chatId.split('|').find((x) => x !== (me && me.username));
        if (peer) await api('/api/messages', { method: 'POST', body: JSON.stringify({ to: peer, type: 'text', text: d.text }) });
        toast('✅ Reply sent');
      } catch (err) { toast('❌ ' + err.message); }
    } else if (d.type === 'a4chand-open-chat' && d.chatId) {
      openChatById(d.chatId);
    }
  });
}
function setNotifPref(on) { notifOn = !!on; localStorage.setItem('a4chand_notif', notifOn ? 'on' : 'off'); toast(notifOn ? 'Notifications ON' : 'Notifications OFF'); }

async function registerPush() {
  // Store a Web Push subscription if the browser offers one; server returns
  // pushConfigured:false until VAPID/FCM keys exist (see README).
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) }).catch(() => {});
  } catch (e) {}
}
// Background polling: when the tab/app is hidden the socket can drop; poll
// unread count every 20s and fire a real system notification on new mail.
setInterval(async () => {
  if (!token || !me || !document.hidden) return;
  try {
    const d = await api('/api/notifications/unread');
    if (d.unread > lastUnread && lastUnread >= 0) {
      notify('A4CHAND', 'You have ' + d.unread + ' unread message' + (d.unread > 1 ? 's' : '') + ' — tap to open.', () => switchTab('chats'));
      playSound('receive');
    }
    lastUnread = d.unread;
  } catch (e) {}
}, 20000);
function toggleNotifs() {
  if (!('Notification' in window)) { toast('Browser notifications are not supported here.'); return; }
  if (Notification.permission === 'granted') {
    setNotifPref(!notifOn);
  } else {
    Notification.requestPermission().then((p) => {
      notifOn = p === 'granted';
      toast(p === 'granted' ? 'Notifications enabled ✓' : 'Notification permission not granted');
    });
  }
}

/* ================= auth ================= */
function showAuthTab(which) {
  $('tab-login').classList.toggle('active', which === 'login');
  $('tab-register').classList.toggle('active', which === 'register');
  $('login-form').classList.toggle('hidden', which !== 'login');
  $('register-form').classList.toggle('hidden', which !== 'register');
  $('auth-error').classList.add('hidden');
  playSound('open');
}
async function doLogin(e) {
  e.preventDefault();
  const username = $('login-username').value.trim();
  const password = $('login-password').value;
  try {
    const d = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    token = d.token; localStorage.setItem('a4chand_token', token);
    enterApp(d.user);
  } catch (err) {
    if (String(err.message).includes('waiting for admin approval')) {
      showError('⏳ ' + err.message);
    } else showError(err.message);
  }
}
async function doRegister(e) {
  e.preventDefault();
  const username = $('reg-username').value.trim();
  const displayName = $('reg-display').value.trim();
  const password = $('reg-password').value;
  try {
    const d = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password, displayName }) });
    playSound('success');
    $('auth-error').classList.remove('hidden');
    $('auth-error').style.background = '#dcfce7'; $('auth-error').style.color = '#166534';
    $('auth-error').textContent = '✅ ' + (d.message || 'Account created — waiting for admin approval.');
    showAuthTab('login');
  } catch (err) { showError(err.message); }
}
async function doLogout() {
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch (e) {}
  token = ''; localStorage.removeItem('a4chand_token');
  if (socket) socket.disconnect();
  location.reload();
}
async function enterApp(user) {
  me = user;
  $('auth-screen').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('me-label').textContent = '👤 ' + me.displayName + ' (@' + me.username + ')';
  if (me.role === 'admin') $('tab-admin').classList.remove('hidden');
  $('set-display').value = me.displayName || '';
  $('set-bio').value = me.bio || '';
  $('set-username').value = me.username;
  $('settings-avatar').src = avatarFor(me);
  const st = $('sound-toggle'); if (st) st.checked = soundEnabled;
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  applyTheme(me.themePref || localStorage.getItem('a4chand_theme') || 'system');
  const nt = $('notif-toggle'); if (nt) nt.checked = notifOn;
  if (me.role === 'admin') { const ma = $('menu-admin'); if (ma) ma.classList.remove('hidden'); }
  registerPush();
  api('/api/notifications/unread').then((d) => { lastUnread = d.unread || 0; }).catch(() => {});
  loadAiStatus(); // masked AI status only (configured yes/no) — no key ever reaches the client
  connectSocket();
  updateComposerButtons();
  await loadAll();
  playSound('success');
}
async function loadAll() {
  await Promise.all([loadChats(), loadContacts(), loadGroups(), loadCommunities(), loadStatusFeed(), loadCalls()]);
  if (me.role === 'admin') loadAdmin();
}

/* ================= theme (Light / Dark / System — per account) ================= */
let themeMedia = null;
function applyTheme(pref) {
  const p = pref || 'system';
  let dark;
  if (p === 'dark') dark = true;
  else if (p === 'light') dark = false;
  else dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.body.classList.toggle('dark', dark);
  try { localStorage.setItem('a4chand_theme', p); } catch (e) {}
  if (themeMedia) themeMedia.onchange = null;
  if (p === 'system' && window.matchMedia) {
    themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
    themeMedia.onchange = () => applyTheme('system');
  }
  document.querySelectorAll('input[name="theme-pick"]').forEach((r) => { r.checked = r.value === p; });
  const dt = $('dark-toggle'); if (dt) dt.checked = dark;
}
async function setTheme(pref) {
  applyTheme(pref);
  playSound('tap');
  if (me) {
    try {
      const d = await api('/api/users/' + me.username, { method: 'PATCH', body: JSON.stringify({ themePref: pref }) });
      if (d.user) me = d.user;
    } catch (e) { /* saved locally; server sync retries next login */ }
  }
  toast(pref === 'dark' ? '🌙 Dark theme on' : pref === 'light' ? '☀️ Light theme on' : '🌓 System theme — follows your phone');
}
function setDarkMode(on) { setTheme(on ? 'dark' : 'light'); }

/* ================= socket ================= */
function connectSocket() {
  socket = io();
  socket.on('connect', () => socket.emit('register', me.username));
  socket.on('message:new', ({ message }) => onIncomingMessage(message));
  socket.on('message:sent', () => {});
  socket.on('message:deleted', ({ id }) => {
    const m = activeMessages.find((x) => x.id === id);
    if (m) { m.deletedForEveryone = true; m.text = ''; m.gift = ''; m.mediaUrl = ''; renderMessages(); }
    loadChats();
  });
  socket.on('message:viewed', ({ id }) => {
    const m = activeMessages.find((x) => x.id === id);
    if (m) { m.viewedBy = [...(m.viewedBy || []), 'x']; m.mediaUrl = ''; renderMessages(); }
  });
  socket.on('typing', ({ from, isTyping }) => {
    if (activeChat && activeChat.kind === 'dm' && activeChat.peer === from) {
      $('typing-ind').textContent = isTyping ? '✍️ typing…' : '';
      $('typing-ind').classList.toggle('hidden', !isTyping);
    }
  });
  socket.on('presence', ({ username, online, lastSeen }) => {
    presenceMap[username] = { online: !!online, lastSeen: lastSeen || Date.now() };
    // Instant, no refresh: update list + header + contact rows in place.
    updatePresenceUI(username);
  });
  socket.on('message:delivered', ({ chatId, messageId }) => {
    // Sender side: my message just reached the recipient's device (2 grey ticks).
    activeMessages.forEach((m) => {
      if (messageId && m.id !== messageId) return;
      if (chatId && m.chatId !== chatId) return;
      const peer = activeChat && activeChat.kind === 'dm' ? activeChat.peer : null;
      if (peer && !(m.deliveredTo || []).includes(peer)) m.deliveredTo = [...(m.deliveredTo || []), peer];
    });
    renderMessages(); loadChats();
  });
  socket.on('message:read', ({ chatId }) => {
    activeMessages.forEach((m) => {
      if (m.chatId !== chatId) return;
      const peer = activeChat && activeChat.kind === 'dm' ? activeChat.peer : null;
      if (peer && !(m.readBy || []).includes(peer)) m.readBy = [...(m.readBy || []), peer];
    });
    renderMessages(); loadChats();
  });
  socket.on('call:ringing', () => { $('call-status').textContent = '📞 Ringing…'; });
  socket.on('call:unavailable', () => { toast('📵 That person is offline — call could not connect.'); if (callLog) { callLog.status = 'missed'; logCall(); } endCallCleanup(); });
  socket.on('status:new', () => loadStatusFeed());
  socket.on('group:updated', () => { loadGroups(); loadChats(); });
  socket.on('approved', () => toast('✅ Your account was approved by A4CHAND — you can log in now!'));
  socket.on('banned', () => { toast('⛔ Your account was banned by the admin.'); setTimeout(doLogout, 2000); });
  socket.on('removed', () => { toast('⛔ Your account was removed by the admin.'); setTimeout(doLogout, 2000); });
  socket.on('call:incoming', ({ from, kind }) => onIncomingCall(from, kind));
  socket.on('call:accepted', () => onCallAccepted());
  socket.on('call:declined', () => { toast('📵 Call declined'); if (callLog) { callLog.status = 'declined'; logCall(); } endCallCleanup(); });
  socket.on('call:ended', () => { toast('📵 Call ended'); endCallCleanup(); });
  socket.on('call:signal', ({ from, data }) => onCallSignal(from, data));
  socket.on('message:reacted', ({ message }) => {
    const m = activeMessages.find((x) => x.id === message.id);
    if (m) { Object.assign(m, message); renderMessages(); }
  });
  socket.on('message:edited', ({ message }) => {
    const m = activeMessages.find((x) => x.id === message.id);
    if (m) { Object.assign(m, message); renderMessages(); }
    loadChats();
  });
}
function updatePresenceUI(username) {
  const pres = presenceMap[username];
  if (!pres) return;
  // chat list rows carry data-peer; refresh them cheaply without losing scroll
  document.querySelectorAll('[data-peer="' + username + '"]').forEach((el) => {
    const sub = el.querySelector('.li-sub');
    if (sub) sub.textContent = pres.online ? '🟢 online' : 'last seen ' + dateStr(pres.lastSeen);
  });
  if (activeChat && activeChat.kind === 'dm' && activeChat.peer === username) {
    if (activeChat.user) { activeChat.user.online = pres.online; activeChat.user.lastSeen = pres.lastSeen; }
    renderChatHeader();
  }
  loadChats();
}
function onIncomingMessage(m) {
  // Voice call with A4CHAND AI: speak the AI's text reply back out loud.
  if (m.from === 'a4chand-ai' && m.type === 'text') speakAi(m.text);
  const isActive = activeChat && activeChat.chatId === m.chatId;
  if (isActive) {
    activeMessages.push(m);
    renderMessages();
    api('/api/messages/' + encodeURIComponent(m.chatId), {}).catch(() => {});
    playSound('receive');
  } else {
    if (!isMuted(m.chatId)) playSound('receive');
    if (isMuted(m.chatId)) { loadChats(); return; }
    const senderName = m.from === 'a4chand' ? 'A4CHAND ✔' : m.from;
    const preview = m.type === 'text' ? m.text : (m.type === 'gift' ? '🎁 sent a gift' : (m.viewOnce ? '👁️ view-once ' + m.type : '📎 ' + m.type));
    const openFn = () => openChatById(m.chatId);
    openFn.chatId = m.chatId;
    notify('💬 ' + senderName, preview.slice(0, 80), openFn);
  }
  loadChats();
}

/* ================= 3-dot menu ================= */
function toggleMenu(e) {
  e.stopPropagation();
  $('main-menu').classList.toggle('hidden');
  playSound('tap');
}
document.addEventListener('click', (e) => {
  const m = $('main-menu');
  if (m && !m.classList.contains('hidden') && !e.target.closest('.menu-wrap')) m.classList.add('hidden');
});
function menuGo(what) {
  $('main-menu').classList.add('hidden');
  playSound('tap');
  if (what === 'logout') { doLogout(); return; }
  if (what === 'newgroup') { openGroupComposer(); return; }
  if (what === 'newcommunity') { openCommunityComposer(); return; }
  if (what === 'broadcast') { openBroadcastComposer(); return; }
  if (what === 'linked') { showLinkedDevices(); return; }
  if (what === 'starred') { showStarred(); return; }
  if (what === 'readall') { readAllChats(); return; }
  if (what === 'theme') {
    const cur = document.body.classList.contains('dark') ? 'dark' : 'light';
    setTheme(cur === 'dark' ? 'light' : 'dark');
    return;
  }
  if (what === 'archived') { showArchived(); return; }
  if (what === 'admin') { switchTab('admin'); return; }
  switchTab('settings');
}
function focusSearch() {
  switchTab('chats');
  const el = $('search-input');
  if (el) { el.focus(); el.scrollIntoView({ block: 'nearest' }); }
  toast('🔍 Type the exact username, then tap ＋ Add person');
}
function setChatFilter(f) {
  chatFilter = f;
  document.querySelectorAll('#filter-chips .chip[data-filter]').forEach((c) =>
    c.classList.toggle('active', c.dataset.filter === f));
  loadChats();
  playSound('tap');
}
function closeChat() {
  if (aiVoiceOn) stopAiVoice();
  exitSelection();
  activeChat = null;
  renderAiChips();
  document.body.classList.remove('chat-open');
  $('chat-view').classList.add('hidden');
  $('empty-state').classList.remove('hidden');
}

/* ================= tabs ================= */
function switchTab(name) {
  if (name === 'status') name = 'updates'; // old name -> Updates tab
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.bn-item').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  ['chats', 'updates', 'groups', 'communities', 'calls', 'contacts', 'admin', 'settings'].forEach((n) => {
    const el = $('panel-' + n);
    if (el) el.classList.toggle('hidden', n !== name);
  });
  playSound('open');
  if (name === 'admin') loadAdmin();
  if (name === 'updates') loadStatusFeed();
  if (name === 'calls') loadCalls();
  if (name === 'communities') loadCommunities();
  if (name === 'groups') loadGroups();
}

/* ================= search + add person ================= */
async function onSearchInput() {
  chatSearchQuery = $('search-input').value.trim();
  loadChats();
}
async function searchUser() {
  const q = $('search-input').value.trim().toLowerCase();
  const box = $('search-result');
  if (!q) { box.classList.add('hidden'); return; }
  try {
    const { user } = await api('/api/users/search?username=' + encodeURIComponent(q));
    const already = contacts.some((c) => c.username === user.username);
    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px">
        <img src="${avatarFor(user)}" class="avatar" style="width:36px;height:36px">
        <div style="flex:1;min-width:0"><b>${esc(user.displayName)}</b>${tick(user)}${adminTag(user)}<br>
        <span style="color:var(--muted)">@${esc(user.username)}${user.online ? ' • 🟢 online' : ''}</span>
        ${user.bio ? '<br><span style="color:var(--muted)">' + esc(user.bio) + '</span>' : ''}</div>
        ${already
          ? `<button class="btn-ghost" onclick="openChatById('${chatIdFor(me.username, user.username)}')">💬 Chat</button>`
          : `<button class="btn-primary small" style="width:auto;margin:0" onclick="addPerson('${esc(user.username)}')">＋ Add person</button>`}
      </div>`;
    box.classList.remove('hidden');
    playSound('open');
  } catch (err) {
    box.innerHTML = '❌ No user found with the exact username <b>' + esc(q) + '</b>. Check the spelling and try again.';
    box.classList.remove('hidden');
    playSound('error');
  }
}
async function addPerson(username) {
  const name = prompt('Save this person as (display name):', username);
  if (name === null) return;
  try {
    await api('/api/contacts', { method: 'POST', body: JSON.stringify({ username, displayName: name || username }) });
    playSound('success');
    toast('✅ ' + username + ' added to your contacts');
    $('search-result').classList.add('hidden');
    $('search-input').value = '';
    await loadContacts(); await loadChats();
    openChatById(chatIdFor(me.username, username));
  } catch (err) { toast('❌ ' + err.message); }
}
async function loadContacts() {
  const d = await api('/api/contacts');
  contacts = d.contacts || [];
  $('contact-list').innerHTML = contacts.length ? contacts.map((c) => `
    <div class="list-item" onclick="openChatById('${chatIdFor(me.username, c.username)}')">
      <img src="${avatarFor(c.user)}" class="avatar">
      <div class="li-body"><div class="li-name">${displayNameOf(c.user, c.displayName)}${tick(c.user)}${adminTag(c.user)}</div>
      <div class="li-sub">@${esc(c.username)}</div></div>
      <button class="btn-ghost" onclick="event.stopPropagation();renameContact('${esc(c.username)}','${esc(c.displayName)}')">✏️</button>
    </div>`).join('') : '<p class="hint" style="padding:10px">No contacts yet. Search a username above (＋) to add someone.</p>';
}
async function renameContact(username, current) {
  const name = prompt('Save as:', current);
  if (!name) return;
  await api('/api/contacts/' + encodeURIComponent(username), { method: 'PATCH', body: JSON.stringify({ displayName: name }) });
  loadContacts(); loadChats();
}

/* ================= chats ================= */
async function loadChats() {
  const d = await api('/api/chats');
  chats = d.chats || [];
  const totalUnread = chats.reduce((s, c) => s + (c.unread || 0), 0);
  const badge = $('badge-chats');
  badge.textContent = totalUnread;
  badge.classList.toggle('hidden', !totalUnread);
  const mb = $('badge-chats-mobile');
  if (mb) { mb.textContent = totalUnread; mb.classList.toggle('hidden', !totalUnread); }
  let list = chats.filter((c) => !isArchived(c.chatId));
  if (chatSearchQuery) {
    const q = chatSearchQuery.toLowerCase();
    list = list.filter((c) => {
      const name = c.kind === 'group' ? c.group.name : displayNameOf(c.user, savedNameFor(c.peer));
      return (name || '').toLowerCase().includes(q) || (c.peer || '').toLowerCase().includes(q);
    });
  }
  if (chatFilter === 'unread') list = list.filter((c) => (c.unread || 0) > 0);
  else if (chatFilter === 'favorites') list = list.filter((c) => isFav(c.chatId));
  else if (chatFilter === 'groups') list = list.filter((c) => c.kind === 'group');
  list = [...list].sort((a, b) => (isPinned(b.chatId) ? 1 : 0) - (isPinned(a.chatId) ? 1 : 0));
  const emptyFor = { unread: 'No unread chats.', favorites: 'No favourite chats yet — long-press a chat header ★ to star it.', groups: 'No groups yet. Create one from the 3-dot menu → New group.' };
  const aiRow = `<div class="list-item ai-row" onclick="openAiChat()">
      <img src="/logo.svg" class="avatar">
      <div class="li-body"><div class="li-name">✨ A4CHAND AI <span class="verified-tick" title="Built-in AI assistant">✔</span></div>
      <div class="li-sub">Ask me anything — I draft replies &amp; write messages</div></div>
      <div class="li-time">AI</div>
    </div>`;
  $('chat-list').innerHTML = (aiRow + (list.length ? list.map((c) => {
    const isGroup = c.kind === 'group';
    const name = isGroup ? c.group.name : displayNameOf(c.user, savedNameFor(c.peer));
    const sub = lastPreview(c.lastMessage);
    const pres = !isGroup && presenceMap[c.peer];
    const subText = pres && pres.online ? '🟢 online' : sub;
    return `<div class="list-item ${activeChat && activeChat.chatId === c.chatId ? 'active' : ''}" data-peer="${esc(c.peer || '')}" onclick="openChatById('${esc(c.chatId)}')">
      <img src="${isGroup ? (c.group.avatarUrl || defaultGroupAvatar(c.group.name)) : avatarFor(c.user)}" class="avatar">
      <div class="li-body"><div class="li-name">${isFav(c.chatId) ? '📌 ' : ''}${isGroup ? '👥 ' + esc(name) : esc(name) + tick(c.user) + adminTag(c.user)}</div>
      <div class="li-sub">${esc(subText)}</div></div>
      <div style="text-align:right">${c.lastMessage ? `<div class="li-time">${timeStr(c.lastMessage.createdAt)}</div>` : ''}
      ${c.unread ? `<span class="unread-dot">${c.unread}</span>` : ''}${isMuted(c.chatId) ? '<div class="li-time">🔕</div>' : ''}${isPinned(c.chatId) ? '<div class="li-time">📌</div>' : ''}</div>
    </div>`;
  }).join('') : '<p class="hint" style="padding:10px">' + (chats.length ? emptyFor[chatFilter] : 'No chats yet. Search a username above (＋) to add a person and start chatting.') + '</p>'));
}
function savedNameFor(username) {
  const c = contacts.find((x) => x.username === username);
  return c ? c.displayName : null;
}
function defaultGroupAvatar(name) {
  const letter = (name || 'G')[0].toUpperCase();
  return 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d9488"/><stop offset="1" stop-color="#0f2a3d"/></linearGradient></defs><rect width="96" height="96" rx="48" fill="url(#g)"/><text x="48" y="64" font-size="46" text-anchor="middle" fill="#fff" font-family="Arial" font-weight="bold">${letter}</text></svg>`);
}
function lastPreview(m) {
  if (!m) return 'Say hi 👋';
  if (m.deletedForEveryone) return '🚫 This message was deleted';
  if (m.type === 'text') return m.text;
  if (m.type === 'gift') return '🎁 ' + (m.gift || 'Gift');
  if (m.viewOnce) return '👁️ View-once ' + m.type;
  return '📎 ' + m.type;
}
async function openChatById(chatId) {
  const chat = chats.find((c) => c.chatId === chatId);
  if (chat) { openChat(chat); return; }
  // not in list yet (e.g. fresh contact) — build it
  if (chatId.startsWith('group:')) { await loadChats(); return; }
  const peer = chatId.split('|').find((x) => x !== me.username);
  try {
    const { user } = await api('/api/users/' + encodeURIComponent(peer));
    openChat({ kind: 'dm', chatId, peer, user });
  } catch (e) { toast('❌ ' + e.message); }
}
function openChat(chat) {
  // Leaving the AI chat ends an AI voice call (normal user calls are untouched).
  if (aiVoiceOn && !(chat.kind === 'dm' && chat.peer === 'a4chand-ai')) stopAiVoice();
  activeChat = chat;
  document.body.classList.add('chat-open');
  $('empty-state').classList.add('hidden');
  $('chat-view').classList.remove('hidden');
  renderChatHeader();
  renderAiChips();
  loadMessages();
  loadChats();
  playSound('open');
}
function renderChatHeader() {
  if (!activeChat) return;
  const isGroup = activeChat.kind === 'group';
  if (isGroup) {
    $('chat-avatar').src = activeChat.group.avatarUrl || defaultGroupAvatar(activeChat.group.name);
    $('chat-name').innerHTML = '👥 ' + esc(activeChat.group.name);
    $('chat-sub').textContent = (activeChat.group.members || []).length + ' members';
  } else {
    const u = activeChat.user;
    $('chat-avatar').src = avatarFor(u);
    $('chat-name').innerHTML = esc(displayNameOf(u, savedNameFor(activeChat.peer))) + tick(u) + adminTag(u);
    $('chat-sub').textContent = u ? (u.online ? 'online' : (u.lastSeen ? 'last seen ' + dateStr(u.lastSeen) : '@' + u.username)) : '';
    const starBtn = $('chat-menu-star');
    if (starBtn) starBtn.textContent = isFav(activeChat.chatId) ? '📌 Unstar this chat' : '⭐ Star this chat';
    const muteBtn = $('chat-menu-mute');
    if (muteBtn) muteBtn.textContent = isMuted(activeChat.chatId) ? '🔔 Unmute notifications' : '🔕 Mute notifications';
  }
  // 🎙️ Call AI button only in the A4CHAND AI chat (normal calls use the phone/video icons).
  const aiBtn = $('ai-call-btn');
  if (aiBtn) aiBtn.classList.toggle('hidden', !(activeChat.kind === 'dm' && activeChat.peer === 'a4chand-ai'));
  updateAiCallBtn();
}
async function loadMessages() {
  if (!activeChat) return;
  const d = await api('/api/messages/' + encodeURIComponent(activeChat.chatId));
  activeMessages = d.messages || [];
  renderMessages();
  loadChats();
}
function dayLabel(ts) {
  const d = new Date(ts), nowD = new Date();
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const yest = new Date(nowD); yest.setDate(yest.getDate() - 1);
  if (sameDay(d, nowD)) return 'Today';
  if (sameDay(d, yest)) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
}
function reactionsHtml(m) {
  const r = m.reactions || {};
  const counts = {};
  Object.values(r).forEach((e) => { counts[e] = (counts[e] || 0) + 1; });
  const keys = Object.keys(counts);
  if (!keys.length) return '';
  return '<div class="reactions">' + keys.map((e) => `<span class="react-chip" onclick="event.stopPropagation();reactTo('${m.id}','${e}')">${e} ${counts[e]}</span>`).join('') + '</div>';
}
function renderMessages() {
  const box = $('messages');
  let lastDay = '';
  box.innerHTML = activeMessages.map((m) => {
    const mine = m.from === me.username;
    const senderName = activeChat.kind === 'group' && !mine ? esc(m.from) : '';
    const aiLabel = m.from === 'a4chand-ai' ? '<span class="ai-tag">✨ A4CHAND AI</span>' : '';
    const day = dayLabel(m.createdAt);
    const sep = day !== lastDay ? `<div class="date-pill">${day}</div>` : '';
    lastDay = day;
    const sel = selectedMsg === m.id ? ' selected' : '';
    const quote = m.replyTo ? `<div class="quote"><div class="quote-from">${esc(m.replyFrom === me.username ? 'You' : (m.replyFrom || ''))}</div><div class="quote-text">${esc(m.replyText || '')}</div></div>` : '';
    if (m.deletedForEveryone) {
      return sep + `<div class="msg ${mine ? 'me' : 'them'} deleted${sel}" data-msg="${m.id}">🚫 This message was deleted<div class="meta">${timeStr(m.createdAt)}</div></div>`;
    }
    let body = '';
    if (m.type === 'text') body = esc(m.text) + (m.edited ? ' <span class="edited-tag">(edited)</span>' : '');
    else if (m.type === 'gift') body = `<div class="gift-big">${esc(m.gift)}</div><div class="gift-label">🎁 Gift sent</div>${m.text ? esc(m.text) : ''}`;
    else if (m.type === 'audio') body = `<audio class="chat-audio" src="${esc(m.mediaUrl)}" controls preload="metadata"></audio>${m.text ? '<div>' + esc(m.text) + '</div>' : ''}`;
    else if (m.viewOnce) {
      const viewed = (m.viewedBy || []).length > 0;
      if (viewed) body = '👁️ Viewed once — disappeared';
      else if (mine) body = mediaHtml(m) + '<div class="meta">👁️ view-once • not opened yet</div>';
      else body = `<button class="view-once-cover" onclick="openViewOnce('${m.id}')">👁️<br>View once ${m.type}<br><small>tap to open — disappears after</small></button>`;
    } else body = mediaHtml(m) + (m.text ? '<div>' + esc(m.text) + '</div>' : '');
    return sep + `<div class="msg ${mine ? 'me' : 'them'}${sel}" data-msg="${m.id}">
      ${senderName ? `<div class="sender">${senderName}</div>` : ''}
      ${aiLabel}
      ${quote}${body}
      ${mine && m.type === 'text' && !m.deletedForEveryone ? `<button class="edit-btn" title="Edit message" onclick="event.stopPropagation();editMessage('${m.id}')">✏️</button>` : ''}
      <div class="meta">${timeStr(m.createdAt)}${mine ? tickHtml(m) : ''}${m.autoReply ? ' • auto-reply' : ''}${m.quality ? ' • ' + esc(m.quality) : ''}${m.muted ? ' • 🔇 muted' : ''}</div>
      ${reactionsHtml(m)}
    </div>`;
  }).join('');
  box.scrollTop = box.scrollHeight;
  bindLongPress();
}
function bindLongPress() {
  document.querySelectorAll('#messages .msg[data-msg]').forEach((el) => {
    el.oncontextmenu = (e) => { e.preventDefault(); enterSelection(el.dataset.msg); };
    let timer = null;
    el.ontouchstart = () => { timer = setTimeout(() => enterSelection(el.dataset.msg), 550); };
    el.ontouchend = () => { if (timer) clearTimeout(timer); };
    el.ontouchmove = () => { if (timer) clearTimeout(timer); };
    el.onclick = () => { if (selectedMsg) enterSelection(el.dataset.msg); };
  });
}
function enterSelection(id) {
  selectedMsg = id;
  const m = activeMessages.find((x) => x.id === id);
  $('chat-header').classList.add('hidden');
  $('select-bar').classList.remove('hidden');
  $('sel-count').textContent = '1';
  $('sel-edit-btn').style.display = (m && m.from === me.username && m.type === 'text' && !m.deletedForEveryone) ? '' : 'none';
  $('react-bar').innerHTML = REACT_EMOJIS.map((e) => `<button onclick="reactTo('${id}','${e}')">${e}</button>`).join('') +
    `<button class="react-plus" onclick="reactTo('${id}','pick')">＋</button>`;
  $('react-bar').classList.remove('hidden');
  renderMessages();
  playSound('tap');
}
function exitSelection() {
  selectedMsg = null;
  $('select-bar').classList.add('hidden');
  $('chat-header').classList.remove('hidden');
  $('react-bar').classList.add('hidden');
  renderMessages();
}
function selMsg() { return activeMessages.find((x) => x.id === selectedMsg); }
function selReply() {
  const m = selMsg(); if (!m) return;
  replyToMsg = m;
  const rp = $('reply-preview');
  rp.innerHTML = `<div class="quote"><div class="quote-from">${esc(m.from === me.username ? 'You' : m.from)}</div><div class="quote-text">${esc(m.type === 'text' ? m.text : (m.type === 'gift' ? '🎁 Gift' : m.type))}</div></div><button class="btn-ghost" onclick="cancelReply()">✖</button>`;
  rp.classList.remove('hidden');
  exitSelection();
  $('msg-input').focus();
}
function cancelReply() { replyToMsg = null; $('reply-preview').classList.add('hidden'); }
async function reactTo(id, emoji) {
  if (emoji === 'pick') { togglePicker('emoji-picker'); $('emoji-picker').dataset.reactTo = id; return; }
  try {
    await api('/api/messages/' + id + '/react', { method: 'POST', body: JSON.stringify({ emoji }) });
    const m = activeMessages.find((x) => x.id === id);
    if (m) {
      const r = { ...(m.reactions || {}) };
      if (r[me.username] === emoji) delete r[me.username]; else r[me.username] = emoji;
      m.reactions = r;
    }
    playSound('tap'); renderMessages();
  } catch (err) { toast('❌ ' + err.message); }
}
async function editMessage(id) {
  const m = activeMessages.find((x) => x.id === id);
  if (!m || m.from !== me.username || m.type !== 'text') return;
  const text = prompt('Edit message:', m.text);
  if (text === null || !text.trim() || text === m.text) return;
  try {
    await api('/api/messages/' + m.id + '/edit', { method: 'POST', body: JSON.stringify({ text: text.trim() }) });
    m.text = text.trim(); m.edited = true;
    playSound('success'); toast('✅ Message edited');
  } catch (err) { toast('❌ ' + err.message); }
  renderMessages(); loadChats();
}
async function selEdit() {
  const m = selMsg(); if (!m) return;
  const wasSelected = selectedMsg;
  exitSelection();
  await editMessage(m.id);
}
function selInfo() {
  const m = selMsg(); if (!m) return;
  const peer = activeChat && activeChat.kind === 'dm' ? activeChat.peer : null;
  const delivered = peer ? (m.deliveredTo || []).includes(peer) : (m.deliveredTo || []).length > 0;
  const seen = peer ? (m.readBy || []).includes(peer) : (m.readBy || []).length > 1;
  const card = $('modal-card');
  card.innerHTML = `<h3>ℹ️ Message info</h3>
    <p>📤 <b>Sent:</b> ${dateStr(m.createdAt)}</p>
    <p>📬 <b>Delivered:</b> ${delivered ? 'Yes' : 'Not yet'}</p>
    <p>👁️ <b>Seen:</b> ${seen ? 'Yes' : 'Not yet'}</p>
    ${m.edited ? '<p>✏️ Edited</p>' : ''}
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
function selDelete() {
  const m = selMsg(); if (!m) return;
  exitSelection();
  askDelete(m.id, m.from === me.username);
}
function selForward() {
  const m = selMsg(); if (!m) return;
  exitSelection();
  const targets = chats.filter((c) => c.chatId !== activeChat.chatId);
  if (!targets.length) { toast('No other chat to forward to yet.'); return; }
  const card = $('modal-card');
  card.innerHTML = `<h3>➡️ Forward to…</h3>
    <div class="row" style="justify-content:flex-start;flex-direction:column;align-items:stretch">
    ${targets.map((c) => `<button class="btn-primary" style="text-align:left" onclick="doForward('${m.id}','${esc(c.chatId)}','${esc(c.kind)}')">${c.kind === 'group' ? '👥 ' + esc(c.group.name) : '👤 ' + esc(displayNameOf(c.user, savedNameFor(c.peer)))}</button>`).join('')}
    <button class="btn-ghost" onclick="closeModal()">Cancel</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function doForward(msgId, chatId, kind) {
  const m = activeMessages.find((x) => x.id === msgId);
  closeModal();
  if (!m) return;
  const saved = activeChat;
  try {
    const body = { type: m.type, text: m.text, mediaUrl: m.mediaUrl, gift: m.gift, quality: m.quality, muted: m.muted };
    if (kind === 'group') body.groupId = chatId.slice(6);
    else body.to = chatId.split('|').find((x) => x !== me.username);
    await api('/api/messages', { method: 'POST', body: JSON.stringify(body) });
    playSound('success'); toast('✅ Forwarded');
    if (saved && saved.chatId === activeChat.chatId) loadMessages();
    loadChats();
  } catch (err) { toast('❌ ' + err.message); }
}
function selMore() {
  const m = selMsg(); if (!m) return;
  const card = $('modal-card');
  card.innerHTML = `<h3>⋮ More</h3>
    <div class="row" style="justify-content:flex-start;flex-direction:column;align-items:stretch">
      <button class="btn-primary" onclick="starMessage('${m.id}')">⭐ Star this message</button>
      <button class="btn-primary" onclick="copyMessage('${m.id}')">📋 Copy text</button>
      <button class="btn-ghost" onclick="closeModal()">Cancel</button></div>`;
  $('modal').classList.remove('hidden');
}
function starMessage(id) {
  const m = activeMessages.find((x) => x.id === id);
  if (!m) return;
  if (!starredMsgs.some((x) => x.id === id)) {
    starredMsgs.push({ id, from: m.from, text: m.type === 'text' ? m.text : m.type, createdAt: m.createdAt });
    try { localStorage.setItem('a4chand_starred', JSON.stringify(starredMsgs)); } catch (e) {}
    toast('⭐ Message starred');
  }
  closeModal(); exitSelection();
}
function copyMessage(id) {
  const m = activeMessages.find((x) => x.id === id);
  if (m && m.text) { navigator.clipboard && navigator.clipboard.writeText(m.text); toast('📋 Copied'); }
  closeModal(); exitSelection();
}
function tickHtml(m) {
  // 1 grey tick = sent (recipient offline), 2 grey = delivered, 2 blue = seen.
  if (activeChat && activeChat.kind === 'group') {
    const others = (activeChat.group.members || []).filter((x) => x !== me.username);
    const seen = others.some((o) => (m.readBy || []).includes(o));
    const del = others.some((o) => (m.deliveredTo || []).includes(o));
    return seen ? ' <span class="ticks seen">✓✓</span>' : del ? ' <span class="ticks">✓✓</span>' : ' <span class="ticks">✓</span>';
  }
  const peer = activeChat ? activeChat.peer : null;
  if (!peer) return ' <span class="ticks">✓</span>';
  if ((m.readBy || []).includes(peer)) return ' <span class="ticks seen">✓✓</span>';
  if ((m.deliveredTo || []).includes(peer)) return ' <span class="ticks">✓✓</span>';
  return ' <span class="ticks">✓</span>';
}
function mediaHtml(m) {
  if (m.type === 'audio') return `<audio class="chat-audio" src="${esc(m.mediaUrl)}" controls preload="metadata"></audio>`;
  if (m.type === 'image') return `<img class="chat-media" src="${esc(m.mediaUrl)}" alt="image">`;
  if (m.type === 'video') return `<video class="chat-media" src="${esc(m.mediaUrl)}" controls preload="metadata"${m.muted ? ' muted' : ''}></video>`;
  return '';
}
async function openViewOnce(id) {
  try {
    const d = await api('/api/messages/' + id + '/viewed', { method: 'POST', body: '{}' });
    const m = activeMessages.find((x) => x.id === id);
    if (m && d.message) { Object.assign(m, d.message); }
    playSound('open');
    toast('👁️ View-once opened — it has now disappeared');
    renderMessages();
  } catch (err) { toast('❌ ' + err.message); }
}
function onMsgKey(e) { if (e.key === 'Enter') sendText(); }
function onTyping() {
  updateComposerButtons();
  if (!activeChat || activeChat.kind !== 'dm' || !socket) return;
  socket.emit('typing', { to: activeChat.peer, isTyping: true });
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => socket.emit('typing', { to: activeChat.peer, isTyping: false }), 1500);
}
function updateComposerButtons() {
  const hasText = !!($('msg-input').value || '').trim();
  $('send-btn').classList.toggle('hidden', !hasText);
  $('mic-btn').classList.toggle('hidden', hasText);
}
async function sendText() {
  const inp = $('msg-input');
  const text = inp.value.trim();
  if (!text || !activeChat) return;
  inp.value = '';
  updateComposerButtons();
  await sendMessage({ type: 'text', text });
  cancelReply();
}
async function sendMessage(payload) {
  if (!activeChat) return;
  if (replyToMsg) {
    payload.replyTo = replyToMsg.id;
    payload.replyFrom = replyToMsg.from;
    payload.replyText = replyToMsg.type === 'text' ? replyToMsg.text
      : replyToMsg.type === 'gift' ? '🎁 Gift' : replyToMsg.type;
  }
  const body = activeChat.kind === 'group'
    ? { ...payload, groupId: activeChat.group.id }
    : { ...payload, to: activeChat.peer };
  try {
    const d = await api('/api/messages', { method: 'POST', body: JSON.stringify(body) });
    activeMessages.push(d.message);
    renderMessages();
    playSound(payload.type === 'gift' ? 'gift' : 'send');
    loadChats();
  } catch (err) { toast('❌ ' + err.message); }
}
function fmtDur(sec) { sec = Math.round(sec || 0); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
function onFilePicked(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !activeChat) return;
  openMediaSheet(file);
}
function openMediaSheet(file) {
  const kind = file.type.startsWith('image/') ? 'image' : 'video';
  pendingMedia = { file, kind, objectUrl: URL.createObjectURL(file) };
  $('sheet-caption').value = '';
  const ao = $('attach-once');
  $('sheet-once').checked = ao ? ao.checked : false;
  $('sheet-size').textContent = (file.size / 1048576).toFixed(1) + ' MB • ' + file.name;
  const v = $('sheet-video'), img = $('sheet-image');
  if (kind === 'video') {
    v.classList.remove('hidden'); img.classList.add('hidden');
    v.src = pendingMedia.objectUrl;
    v.onloadedmetadata = () => { $('sheet-duration').textContent = fmtDur(v.duration); };
    $('sheet-duration').textContent = '…';
  } else {
    v.classList.add('hidden'); img.classList.remove('hidden');
    img.src = pendingMedia.objectUrl;
    $('sheet-duration').textContent = 'Photo';
  }
  $('video-sheet').classList.remove('hidden');
  playSound('open');
}
function closeVideoSheet() {
  $('video-sheet').classList.add('hidden');
  if (pendingMedia) { URL.revokeObjectURL(pendingMedia.objectUrl); pendingMedia = null; }
}
async function confirmSendMedia() {
  if (!pendingMedia || !activeChat) return;
  const { file, kind } = pendingMedia;
  const caption = $('sheet-caption').value.trim();
  const quality = $('sheet-quality').value;
  const muted = $('sheet-audio').value === 'mute';
  const viewOnce = $('sheet-once').checked;
  closeVideoSheet();
  await sendMedia(file, kind, { caption, quality, muted, viewOnce });
}
async function sendMedia(file, kind, opts) {
  if (!file || !activeChat) return;
  opts = opts || {};
  const fd = new FormData();
  fd.append('file', file);
  try {
    toast('⬆️ Uploading ' + kind + '…');
    const res = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Upload failed');
    await sendMessage({ type: kind, mediaUrl: d.url, text: opts.caption || '', viewOnce: !!opts.viewOnce, quality: opts.quality || '', muted: !!opts.muted });
    const ao = $('attach-once'); if (ao) ao.checked = false;
  } catch (err) { toast('❌ ' + err.message); }
}
function askDelete(id, mine) {
  const card = $('modal-card');
  card.innerHTML = `<h3>🗑 Delete message</h3>
    <div class="row" style="justify-content:flex-start;flex-direction:column;align-items:stretch">
      <button class="btn-primary" onclick="doDelete('${id}','me')">Delete for me</button>
      ${mine ? `<button class="btn-danger" onclick="doDelete('${id}','everyone')">Delete for everyone</button>` : ''}
      <button class="btn-ghost" onclick="closeModal()">Cancel</button>
    </div>`;
  $('modal').classList.remove('hidden');
}
async function doDelete(id, mode) {
  closeModal();
  try {
    await api('/api/messages/' + id + '/delete', { method: 'POST', body: JSON.stringify({ mode }) });
    if (mode === 'me') activeMessages = activeMessages.filter((m) => m.id !== id);
    else {
      const m = activeMessages.find((x) => x.id === id);
      if (m) { m.deletedForEveryone = true; m.text = ''; m.gift = ''; m.mediaUrl = ''; }
    }
    renderMessages(); loadChats();
    playSound('tap');
  } catch (err) { toast('❌ ' + err.message); }
}
function closeModal() { $('modal').classList.add('hidden'); }
function showChatInfo() {
  if (!activeChat) return;
  const card = $('modal-card');
  if (activeChat.kind === 'group') {
    const g = activeChat.group;
    card.innerHTML = `<h3>👥 ${esc(g.name)}</h3>
      <p class="hint">${esc(g.description || '')}</p>
      <h4 style="margin:10px 0 6px">Members (${(g.members || []).length})</h4>
      <div>${(g.members || []).map((m) => `<div style="padding:4px 0">👤 ${esc(m)}</div>`).join('')}</div>
      <div class="row"><input id="add-member-input" placeholder="Add member by username" style="flex:1;margin:0">
      <button class="btn-primary" onclick="addGroupMember()">Add</button></div>
      <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button></div>`;
  } else {
    const u = activeChat.user;
    card.innerHTML = `<h3>${esc(displayNameOf(u, savedNameFor(activeChat.peer)))}${tick(u)}</h3>
      <p>@${esc(activeChat.peer)}</p>
      <p class="hint">${esc((u && u.bio) || '')}</p>
      <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button></div>`;
  }
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function addGroupMember() {
  const username = $('add-member-input').value.trim();
  if (!username) return;
  try {
    const d = await api('/api/groups/' + activeChat.group.id + '/members', { method: 'POST', body: JSON.stringify({ username }) });
    activeChat.group = { ...activeChat.group, members: d.group.members };
    playSound('success'); toast('✅ ' + username + ' added to the group');
    renderChatHeader(); showChatInfo(); loadGroups();
  } catch (err) { toast('❌ ' + err.message); }
}

/* ================= chat 3-dot menu ================= */
function toggleChatMenu(e) {
  e.stopPropagation();
  $('chat-menu').classList.toggle('hidden');
  playSound('tap');
}
document.addEventListener('click', (e) => {
  const m = $('chat-menu');
  if (m && !m.classList.contains('hidden') && !e.target.closest('.menu-wrap')) m.classList.add('hidden');
});
function chatMenuGo(what) {
  $('chat-menu').classList.add('hidden');
  if (!activeChat) return;
  if (what === 'info') { showChatInfo(); return; }
  if (what === 'star') {
    if (isFav(activeChat.chatId)) favChats.delete(activeChat.chatId);
    else favChats.add(activeChat.chatId);
    persistSet('a4chand_favs', favChats);
    toast(isFav(activeChat.chatId) ? '📌 Chat starred (see Favorites filter)' : 'Chat unstarred');
    renderChatHeader(); loadChats();
    return;
  }
  if (what === 'mute') {
    if (isMuted(activeChat.chatId)) mutedChats.delete(activeChat.chatId);
    else mutedChats.add(activeChat.chatId);
    persistSet('a4chand_muted', mutedChats);
    toast(isMuted(activeChat.chatId) ? '🔕 Chat muted' : '🔔 Chat unmuted');
    renderChatHeader(); loadChats();
    return;
  }
  if (what === 'pin') {
    if (isPinned(activeChat.chatId)) pinnedChats.delete(activeChat.chatId);
    else pinnedChats.add(activeChat.chatId);
    persistSet('a4chand_pinned', pinnedChats);
    toast(isPinned(activeChat.chatId) ? '📌 Chat pinned to the top' : 'Chat unpinned');
    loadChats();
    return;
  }
  if (what === 'archive') {
    archivedChats.add(activeChat.chatId);
    persistSet('a4chand_archived', archivedChats);
    toast('📦 Chat archived — find it in the 3-dot menu → Archived chats');
    closeChat(); loadChats();
    return;
  }
  if (what === 'search') {
    const q = prompt('Search this chat for:');
    if (!q) return;
    const found = activeMessages.filter((m) => (m.text || '').toLowerCase().includes(q.toLowerCase()));
    toast(found.length ? `🔍 ${found.length} message(s) contain “${q}”` : `🔍 Nothing found for “${q}”`);
  }
}

/* ================= attach sheet (+) ================= */
function openAttachSheet() {
  if (!activeChat) { toast('Open a chat first.'); return; }
  $('attach-sheet').classList.remove('hidden');
  playSound('open');
}
function attachPickFile() { $('attach-sheet').classList.add('hidden'); document.getElementById('file-input').click(); }
function attachCamera() { $('attach-sheet').classList.add('hidden'); openCameraRecorder(); }
function attachEmoji() { $('attach-sheet').classList.add('hidden'); togglePicker('emoji-picker'); }

/* ================= voice notes ================= */
async function toggleVoiceNote() {
  if (vnRecorder && vnRecorder.state === 'recording') { stopVoiceNote(true); return; }
  if (!activeChat) { toast('Open a chat first, then record.'); return; }
  try {
    vnStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) { toast('❌ Cannot access microphone: ' + e.message); return; }
  vnChunks = [];
  try { vnRecorder = new MediaRecorder(vnStream); }
  catch (e) { vnRecorder = new MediaRecorder(vnStream, {}); }
  vnRecorder.ondataavailable = (e) => { if (e.data && e.data.size) vnChunks.push(e.data); };
  vnRecorder.onstop = async () => {
    const blob = new Blob(vnChunks, { type: vnRecorder.mimeType || 'audio/webm' });
    if (vnStream) { vnStream.getTracks().forEach((t) => t.stop()); vnStream = null; }
    if (vnChunks.length && blob.size > 500) {
      await sendMedia(new File([blob], 'voice-note.webm', { type: blob.type }), 'audio', {});
    }
  };
  vnRecorder.start();
  vnStart = Date.now();
  $('voice-rec').classList.remove('hidden');
  $('mic-btn').textContent = '■';
  vnTimer = setInterval(() => { $('voice-rec-time').textContent = fmtDur((Date.now() - vnStart) / 1000); }, 500);
  playSound('tap');
}
function stopVoiceNote(send) {
  if (vnTimer) { clearInterval(vnTimer); vnTimer = null; }
  $('voice-rec').classList.add('hidden');
  $('mic-btn').textContent = '🎙️';
  if (vnRecorder && vnRecorder.state === 'recording') vnRecorder.stop();
  else if (!send) { vnChunks = []; if (vnStream) { vnStream.getTracks().forEach((t) => t.stop()); vnStream = null; } }
}
function cancelVoiceNote() {
  vnChunks = [];
  stopVoiceNote(false);
  toast('Voice note discarded');
}

/* ================= in-app camera recorder ================= */
let camStream = null, camRecorder = null, camChunks = [], camRecording = false;
async function openCameraRecorder() {
  if (!activeChat) { toast('Open a chat first, then record.'); return; }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (e) { toast('❌ Cannot open camera: ' + e.message); return; }
  $('cam-preview').srcObject = camStream;
  $('camera-modal').classList.remove('hidden');
  $('cam-status').textContent = 'Camera preview. Tap Record, then Stop to send.';
  $('cam-record-btn').textContent = '● Record';
  camRecording = false;
}
function toggleRecording() {
  if (!camRecording) {
    camChunks = [];
    try { camRecorder = new MediaRecorder(camStream, { mimeType: 'video/webm' }); }
    catch (e) { camRecorder = new MediaRecorder(camStream); }
    camRecorder.ondataavailable = (e) => { if (e.data && e.data.size) camChunks.push(e.data); };
    camRecorder.onstop = () => {
      const blob = new Blob(camChunks, { type: 'video/webm' });
      closeCamera();
      openMediaSheet(new File([blob], 'camera-recording.webm', { type: 'video/webm' }));
    };
    camRecorder.start();
    camRecording = true;
    $('cam-record-btn').textContent = '■ Stop & send';
    $('cam-status').innerHTML = '<span class="rec-dot"></span> Recording… tap Stop to finish.';
  } else {
    camRecorder.stop();
    camRecording = false;
  }
}
function closeCamera() {
  $('camera-modal').classList.add('hidden');
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  if (camRecorder && camRecorder.state !== 'inactive') { try { camRecorder.stop(); } catch (e) {} }
  $('cam-preview').srcObject = null;
}

/* ================= emoji + gift pickers ================= */
const EMOJIS = ['😀','😂','😍','🥰','😎','😭','😡','👍','👏','🙏','❤️','🔥','🎉','😅','🤔','😴','🥳','😇','🤣','😘','😜','🤩','😢','😱','👋','💪','🙌','✨','💯','🌹'];
const GIFTS = [['🌹','Rose'],['🎁','Gift Box'],['💎','Diamond'],['🍫','Chocolate'],['☕','Coffee'],['🎂','Cake'],['❤️','Love'],['⭐','Star'],['🧸','Teddy'],['👑','Crown'],['💐','Bouquet'],['🍓','Strawberry']];
function togglePicker(id) {
  const el = $(id);
  const other = id === 'emoji-picker' ? $('gift-picker') : $('emoji-picker');
  other.classList.add('hidden');
  if (!el.classList.contains('hidden')) { el.classList.add('hidden'); return; }
  if (id === 'emoji-picker') {
    el.innerHTML = EMOJIS.map((e) => `<button onclick="insertEmoji('${e}')">${e}</button>`).join('');
  } else {
    // gift button opens one sheet with Emoji + Gifts tabs (emoji stays reachable)
    el.innerHTML = `<div style="grid-column:1/-1;display:flex;gap:6px">
        <button class="btn-primary small" style="flex:1;margin:0" onclick="showGiftTab('emoji')">😀 Emoji</button>
        <button class="btn-primary small" style="flex:1;margin:0" onclick="showGiftTab('gifts')">🎁 Gifts</button></div>
      <div id="gift-tab-body" style="grid-column:1/-1;display:contents"></div>`;
    showGiftTab('gifts');
  }
  el.classList.remove('hidden');
  playSound('open');
}
function showGiftTab(which) {
  const body = $('gift-tab-body');
  if (!body) return;
  if (which === 'emoji') body.innerHTML = EMOJIS.map((e) => `<button onclick="insertEmoji('${e}')">${e}</button>`).join('');
  else body.innerHTML = GIFTS.map(([e, label]) => `<button class="gift-opt" onclick="sendGift('${e}')"><span>${e}</span>${label}</button>`).join('');
}
function insertEmoji(e) {
  const reactTo = $('emoji-picker').dataset.reactTo;
  if (reactTo) { delete $('emoji-picker').dataset.reactTo; $('emoji-picker').classList.add('hidden'); reactToId(reactTo, e); return; }
  $('msg-input').value += e;
  $('msg-input').focus();
  updateComposerButtons();
  $('emoji-picker').classList.add('hidden');
}
async function reactToId(id, emoji) { await reactTo(id, emoji); }
function sendGift(emoji) {
  $('gift-picker').classList.add('hidden');
  sendMessage({ type: 'gift', gift: emoji });
}

function showArchived() {
  const card = $('modal-card');
  const items = [...archivedChats].map((chatId) => {
    const c = chats.find((x) => x.chatId === chatId);
    const name = c ? (c.kind === 'group' ? c.group.name : displayNameOf(c.user, savedNameFor(c.peer))) : chatId;
    return `<div class="admin-user"><div class="grow"><b>${esc(name)}</b><br><span class="hint">${esc(chatId)}</span></div>
      <button class="btn-ghost" onclick="unarchiveChat('${esc(chatId)}')">↩️ Unarchive</button></div>`;
  }).join('');
  card.innerHTML = `<h3>📦 Archived chats</h3>
    ${items || '<p class="hint">No archived chats. Long-press a chat header → ⋮ → Archive to hide a chat here.</p>'}
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
function unarchiveChat(chatId) {
  archivedChats.delete(chatId);
  persistSet('a4chand_archived', archivedChats);
  closeModal(); loadChats(); toast('↩️ Chat unarchived');
}

/* ================= 3-dot menu extras ================= */
function openBroadcastComposer() {
  if (!contacts.length) { toast('Add a person first (search a username above), then broadcast.'); return; }
  const card = $('modal-card');
  card.innerHTML = `<h3>📣 Broadcast list</h3>
    <p class="hint">Send the same message to several people — each gets it as their own private chat.</p>
    <div style="max-height:30vh;overflow-y:auto;margin:8px 0">
    ${contacts.map((c) => `<label class="sound-row" style="padding:4px 0"><input type="checkbox" class="bc-pick" value="${esc(c.username)}"> ${esc(c.displayName)} (@${esc(c.username)})</label>`).join('')}
    </div>
    <textarea id="bc-text" rows="3" placeholder="Message to broadcast…"></textarea>
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Cancel</button>
    <button class="btn-primary" onclick="sendBroadcast()">Send to all picked</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function sendBroadcast() {
  const text = $('bc-text').value.trim();
  const picked = [...document.querySelectorAll('.bc-pick:checked')].map((x) => x.value);
  if (!text || !picked.length) { toast('Pick at least one person and write a message.'); return; }
  closeModal();
  let ok = 0;
  for (const to of picked) {
    try { await api('/api/messages', { method: 'POST', body: JSON.stringify({ to, type: 'text', text }) }); ok++; }
    catch (e) { /* one failed recipient must not stop the rest */ }
  }
  playSound('success'); toast(`✅ Broadcast sent to ${ok} of ${picked.length} people`);
  loadChats();
}
function showLinkedDevices() {
  const card = $('modal-card');
  card.innerHTML = `<h3>🔗 Linked devices</h3>
    <p>A4CHAND works like WhatsApp linked devices: log in with the <b>same username + password</b> on any phone or laptop and all your chats, photos and videos are there — the online database is the single source of truth.</p>
    <p class="hint" style="margin-top:8px">This session: this browser/device.<br>To link another device, open the app there and log in with @${esc(me.username)}.</p>
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
function showStarred() {
  const card = $('modal-card');
  card.innerHTML = `<h3>⭐ Starred messages</h3>
    ${starredMsgs.length ? starredMsgs.map((m) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><b>${esc(m.from)}</b> <span class="hint">${dateStr(m.createdAt)}</span><br>${esc(m.text)}</div>`).join('') : '<p class="hint">Nothing starred yet. Long-press any message → ⋮ → Star this message.</p>'}
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function readAllChats() {
  toast('✅ Marking all chats as read…');
  for (const c of chats) {
    try { await api('/api/messages/' + encodeURIComponent(c.chatId)); } catch (e) {}
  }
  await loadChats();
  toast('✅ All chats marked as read');
}

/* ================= A4CHAND AI ================= */
async function openAiChat() {
  try {
    const { user } = await api('/api/users/a4chand-ai');
    openChat({ kind: 'dm', chatId: chatIdFor(me.username, 'a4chand-ai'), peer: 'a4chand-ai', user });
  } catch (err) {
    // The AI chat must open even if the profile lookup fails (e.g. an older
    // database without the bot row, or a network hiccup) — open it with a
    // built-in profile instead of just showing an error and doing nothing.
    toast('⚠️ AI profile lookup failed (' + err.message + ') — opening the AI chat anyway.');
    openChat({ kind: 'dm', chatId: chatIdFor(me.username, 'a4chand-ai'), peer: 'a4chand-ai',
      user: { username: 'a4chand-ai', displayName: 'A4CHAND AI', bio: '✨ Built-in AI assistant', avatarUrl: '/logo.svg', role: 'user', verified: true, approved: true } });
  }
}
const AI_CHIPS = [
  ['✍️ Draft a reply', 'draft a reply: '],
  ['🎂 Birthday wish', 'write a birthday wish'],
  ['🙏 Sorry message', 'write a sorry message'],
  ['🎬 Video edit plan', 'Plan a video edit for my clip: '],
  ['#️⃣ Caption + hashtags', 'Write a caption and hashtags for my video: '],
  ['💡 Bio ideas', 'bio ideas'],
  ['😄 Tell a joke', 'tell me a joke'],
  ['❓ What can you do?', 'help'],
];
function renderAiChips() {
  const el = $('ai-chips');
  if (!el) return;
  const isAi = activeChat && activeChat.kind === 'dm' && activeChat.peer === 'a4chand-ai';
  el.classList.toggle('hidden', !isAi);
  if (isAi) {
    const hint = aiStatusCache
      ? (aiStatusCache.configured
        ? (aiStatusCache.lastError
          ? `<span class="ai-status-hint">⚠️ Gemini error (${aiStatusCache.lastError.status != null ? aiStatusCache.lastError.status : '?'}${aiStatusCache.lastError.reason ? ' • ' + aiStatusCache.lastError.reason : ''}) — built-in replies for now, see Settings for the fix</span>`
          : '<span class="ai-status-hint">✨ Real AI on (Gemini)</span>')
        : '<span class="ai-status-hint">Built-in replies — admin can connect Gemini</span>')
      : '';
    el.innerHTML = hint + AI_CHIPS.map(([label, prompt]) => `<button class="ai-chip" onclick="sendAiPrompt('${prompt.replace(/'/g, '')}')">${label}</button>`).join('');
  }
}
async function sendAiPrompt(prompt) {
  if (!activeChat) return;
  $('msg-input').value = prompt;
  updateComposerButtons();
  await sendText();
}

/* ================= voice call with A4CHAND AI (browser speech only) =================
 * No server voice pipeline, no extra keys: the browser's SpeechRecognition
 * turns your voice into a normal text message to A4CHAND AI, and
 * speechSynthesis reads the AI's text reply back out loud. Normal
 * user-to-user voice/video calls (startCall) are completely untouched. */
function aiSpeechSupported() { return ('SpeechRecognition' in window) || ('webkitSpeechRecognition' in window); }
function updateAiCallBtn() {
  const b = $('ai-call-btn');
  if (!b) return;
  b.textContent = aiVoiceOn ? '🔴' : '🎙️';
  b.title = aiVoiceOn ? 'End AI voice call' : 'Talk to A4CHAND AI (voice)';
}
function callAi() {
  if (!activeChat || activeChat.peer !== 'a4chand-ai') return;
  if (aiVoiceOn) { stopAiVoice(); return; }
  if (!aiSpeechSupported()) {
    toast('🎙️ Voice input needs Chrome (Android / desktop) — type your message to A4CHAND AI instead.');
    return;
  }
  aiVoiceOn = true;
  playSound('open');
  toast('🎙️ Talking to A4CHAND AI — speak now, I will send what you say as a message.');
  updateAiCallBtn();
  startAiListening();
}
function startAiListening() {
  if (!aiVoiceOn) return;
  try {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    aiRecognition = new SR();
    aiRecognition.lang = navigator.language || 'en-US';
    aiRecognition.interimResults = false;
    aiRecognition.maxAlternatives = 1;
    $('typing-ind').textContent = '🎙️ Listening to A4CHAND AI… speak now';
    $('typing-ind').classList.remove('hidden');
    aiRecognition.onresult = (e) => {
      const said = (e.results[0] && e.results[0][0] && e.results[0][0].transcript) || '';
      if (said.trim()) {
        $('msg-input').value = said.trim();
        updateComposerButtons();
        sendText();
      }
    };
    aiRecognition.onend = () => {
      $('typing-ind').classList.add('hidden');
      // Keep listening until the user ends the AI call (unless the AI is speaking back).
      if (aiVoiceOn && !aiSpeaking) { try { aiRecognition.start(); } catch (err) {} }
    };
    aiRecognition.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        toast('🎙️ Microphone blocked — allow mic permission and try again.');
        stopAiVoice();
      }
    };
    aiRecognition.start();
  } catch (err) { toast('🎙️ Could not start voice input: ' + err.message); stopAiVoice(); }
}
function stopAiVoice() {
  aiVoiceOn = false; aiSpeaking = false;
  try { if (aiRecognition) aiRecognition.stop(); } catch (e) {}
  try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) {}
  const ti = $('typing-ind'); if (ti) ti.classList.add('hidden');
  updateAiCallBtn();
  toast('🎙️ AI voice call ended');
}
function speakAi(text) {
  if (!aiVoiceOn || !('speechSynthesis' in window)) return;
  try {
    const clean = String(text || '').replace(/[*#_`>]/g, '').slice(0, 1000);
    if (!clean.trim()) return;
    aiSpeaking = true;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = navigator.language || 'en-US';
    u.onend = () => { aiSpeaking = false; };
    u.onerror = () => { aiSpeaking = false; };
    window.speechSynthesis.speak(u);
  } catch (e) { aiSpeaking = false; }
}

/* ================= status (24h) ================= */
async function loadStatusFeed() {
  try {
    const d = await api('/api/status/feed');
    statusFeed = d.statuses || [];
    const byUser = {};
    statusFeed.forEach((s) => { (byUser[s.user] = byUser[s.user] || []).push(s); });
    $('status-feed').innerHTML = Object.keys(byUser).length ? Object.keys(byUser).map((u) => {
      const list = byUser[u];
      const first = list[0];
      const isMe = u === me.username;
      return `<div class="list-item" onclick="viewStatus('${esc(u)}')">
        <img src="${avatarFor({ username: u, displayName: u })}" class="avatar status-ring">
        <div class="li-body"><div class="li-name">${isMe ? 'My status' : esc(u)}${u === 'a4chand' ? tick({ verified: true }) : ''}</div>
        <div class="li-sub">${list.length} update${list.length > 1 ? 's' : ''} • ${timeStr(first.createdAt)}</div></div>
      </div>`;
    }).join('') : '<p class="hint" style="padding:10px">No status yet. Post one — it disappears after 24 hours.</p>';
  } catch (e) { /* feed loads after login only */ }
}
function openStatusComposer() {
  const card = $('modal-card');
  card.innerHTML = `<h3>● Post status</h3>
    <textarea id="status-text" rows="3" placeholder="What's on your mind?"></textarea>
    <label style="font-size:13px;color:var(--muted)">Photo / video (optional)
      <input type="file" id="status-file" accept="image/*,video/*"></label>
    <p class="hint">Visible to your contacts for 24 hours.</p>
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Cancel</button>
    <button class="btn-primary" onclick="postStatus()">Post</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function postStatus() {
  const text = $('status-text').value.trim();
  const file = $('status-file').files[0];
  let type = 'text', mediaUrl = '';
  if (file) {
    type = file.type.startsWith('image/') ? 'image' : 'video';
    const fd = new FormData(); fd.append('file', file);
    const res = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    const d = await res.json();
    if (!res.ok) { toast('❌ ' + (d.error || 'Upload failed')); return; }
    mediaUrl = d.url;
  }
  try {
    await api('/api/status', { method: 'POST', body: JSON.stringify({ type, text, mediaUrl }) });
    closeModal(); playSound('success'); toast('✅ Status posted (24 hours)');
    loadStatusFeed();
  } catch (err) { toast('❌ ' + err.message); }
}
async function viewStatus(username) {
  const list = statusFeed.filter((s) => s.user === username);
  if (!list.length) return;
  const s = list[0];
  const card = $('modal-card');
  card.innerHTML = `<div class="status-viewer"><h3>${username === me.username ? 'My status' : esc(username)}</h3>
    ${s.type === 'text' ? `<p style="font-size:18px;padding:10px 0">${esc(s.text)}</p>`
      : s.type === 'image' ? `<img src="${esc(s.mediaUrl)}">` : `<video src="${esc(s.mediaUrl)}" controls autoplay style="width:100%"></video>`}
    ${s.type !== 'text' && s.text ? `<p>${esc(s.text)}</p>` : ''}
    <p class="hint">👁️ ${s.viewers.length} views • expires ${dateStr(s.expiresAt)}</p>
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Close</button>
    ${s.user === me.username ? `<button class="btn-danger" onclick="deleteStatus('${s.id}')">Delete</button>` : ''}</div></div>`;
  $('modal').classList.remove('hidden');
  try { await api('/api/status/' + s.id + '/view', { method: 'POST', body: '{}' }); } catch (e) {}
  playSound('open');
}
async function deleteStatus(id) {
  await api('/api/status/' + id, { method: 'DELETE' });
  closeModal(); loadStatusFeed();
}

/* ================= groups ================= */
async function loadGroups() {
  const d = await api('/api/groups');
  myGroups = d.groups || [];
  $('group-list').innerHTML = myGroups.length ? myGroups.map((g) => `
    <div class="list-item" onclick="openChatById('group:${g.id}')">
      <img src="${g.avatarUrl || defaultGroupAvatar(g.name)}" class="avatar">
      <div class="li-body"><div class="li-name">👥 ${esc(g.name)}</div>
      <div class="li-sub">${g.members.length} members</div></div>
    </div>`).join('') : '<p class="hint" style="padding:10px">No groups yet. Create one and add members.</p>';
}
function openGroupComposer() {
  const card = $('modal-card');
  card.innerHTML = `<h3>👥 New group</h3>
    <input id="group-name" placeholder="Group name" maxlength="60">
    <input id="group-desc" placeholder="Description (optional)" maxlength="200">
    <input id="group-members" placeholder="Add members — usernames, comma separated">
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Cancel</button>
    <button class="btn-primary" onclick="createGroup()">Create group</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function createGroup() {
  const name = $('group-name').value.trim();
  const description = $('group-desc').value.trim();
  const members = $('group-members').value.split(',').map((s) => s.trim()).filter(Boolean);
  try {
    const d = await api('/api/groups', { method: 'POST', body: JSON.stringify({ name, description, members }) });
    closeModal(); playSound('success'); toast('✅ Group "' + d.group.name + '" created');
    await loadGroups(); await loadChats();
    openChatById('group:' + d.group.id);
  } catch (err) { toast('❌ ' + err.message); }
}

/* ================= communities ================= */
async function loadCommunities() {
  const d = await api('/api/communities');
  myCommunities = d.communities || [];
  $('community-list').innerHTML = myCommunities.length ? myCommunities.map((c) => `
    <div class="list-item" style="flex-direction:column;align-items:flex-start;cursor:default">
      <div style="display:flex;gap:10px;align-items:center;width:100%">
        <img src="${defaultGroupAvatar(c.name)}" class="avatar">
        <div class="li-body"><div class="li-name">🏘 ${esc(c.name)}</div>
        <div class="li-sub">${c.members.length} members • ${c.groups.length} groups</div></div>
      </div>
      <div style="padding:6px 0 0 54px;font-size:13px">
        ${c.groups.map((g) => `<div style="padding:2px 0">👥 <a href="#" onclick="event.preventDefault();openChatById('group:${g.id}')">${esc(g.name)}</a></div>`).join('') || '<span class="hint">No groups in this community yet.</span>'}
        <div style="margin-top:6px;display:flex;gap:6px">
          <button class="btn-ghost" onclick="addGroupToCommunity('${c.id}')">＋ Add group</button>
          <button class="btn-ghost" onclick="addMemberToCommunity('${c.id}')">＋ Add member</button>
        </div>
      </div>
    </div>`).join('') : '<p class="hint" style="padding:10px">No communities yet. Create one to hold multiple groups.</p>';
}
function openCommunityComposer() {
  const card = $('modal-card');
  card.innerHTML = `<h3>🏘 New community</h3>
    <input id="comm-name" placeholder="Community name" maxlength="60">
    <input id="comm-desc" placeholder="Description (optional)" maxlength="200">
    <div class="row"><button class="btn-ghost" onclick="closeModal()">Cancel</button>
    <button class="btn-primary" onclick="createCommunity()">Create community</button></div>`;
  $('modal').classList.remove('hidden');
  playSound('open');
}
async function createCommunity() {
  const name = $('comm-name').value.trim();
  const description = $('comm-desc').value.trim();
  try {
    await api('/api/communities', { method: 'POST', body: JSON.stringify({ name, description }) });
    closeModal(); playSound('success'); toast('✅ Community "' + name + '" created');
    loadCommunities();
  } catch (err) { toast('❌ ' + err.message); }
}
async function addGroupToCommunity(commId) {
  if (!myGroups.length) { toast('Create a group first, then add it here.'); return; }
  const gid = prompt('Pick a group:\n' + myGroups.map((g, i) => (i + 1) + '. ' + g.name).join('\n') + '\n\nType the number:', '1');
  const g = myGroups[parseInt(gid, 10) - 1];
  if (!g) return;
  try {
    await api('/api/communities/' + commId + '/groups', { method: 'POST', body: JSON.stringify({ groupId: g.id }) });
    playSound('success'); toast('✅ Group added to community');
    loadCommunities(); loadGroups();
  } catch (err) { toast('❌ ' + err.message); }
}
async function addMemberToCommunity(commId) {
  const username = prompt('Add member by exact username:');
  if (!username) return;
  try {
    await api('/api/communities/' + commId + '/members', { method: 'POST', body: JSON.stringify({ username }) });
    playSound('success'); toast('✅ ' + username + ' added to the community');
    loadCommunities();
  } catch (err) { toast('❌ ' + err.message); }
}

/* ================= settings / profile ================= */
async function uploadAvatar(e) {
  const file = e.target.files[0];
  if (!file) return;
  const fd = new FormData(); fd.append('file', file);
  try {
    const res = await fetch('/api/upload/avatar', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Upload failed');
    await api('/api/users/' + me.username, { method: 'PATCH', body: JSON.stringify({ avatarUrl: d.url }) });
    me.avatarUrl = d.url;
    $('settings-avatar').src = d.url;
    playSound('success'); toast('✅ Profile photo updated');
  } catch (err) { toast('❌ ' + err.message); }
}
async function loadAiStatus() {
  try { aiStatusCache = await api('/api/ai/status'); } catch (e) { aiStatusCache = null; }
  const line = $('ai-status-line');
  if (line) {
    line.textContent = aiStatusCache
      ? (aiStatusCache.configured
        ? (aiStatusCache.lastError
          ? '⚠️ Gemini key is set, but the last AI call failed (' + (aiStatusCache.lastError.status != null ? aiStatusCache.lastError.status : '?') + (aiStatusCache.lastError.reason ? ' • ' + aiStatusCache.lastError.reason : '') + '): ' + (aiStatusCache.lastError.message || '') + (aiStatusCache.lastError.fix ? ' Fix: ' + aiStatusCache.lastError.fix : '')
          : '✅ Real AI is connected (Google Gemini) — A4CHAND AI gives full AI answers.')
        : 'ℹ️ Built-in replies for now — the admin can connect a free Gemini key in the Admin panel.')
      : '';
  }
  renderAiChips();
  return aiStatusCache;
}
// Refresh just the AI status line inside the Admin panel (without
// re-rendering the whole panel, which would wipe the message just shown).
async function refreshAdminAiStatus() {
  try {
    const s = await api('/api/admin/ai/status');
    const el = $('admin-ai-status');
    if (el) {
      el.textContent = 'Status: ' + (s.configured ? '✅ Connected — Gemini ' + s.model + ' (key source: ' + s.source + ')' : '⚪ Not connected — A4CHAND AI uses built-in replies')
        + (s.lastError ? ' — ⚠️ last error: ' + (s.lastError.message || s.lastError.reason || '') : '');
    }
  } catch (e) {}
}
// The shared Gemini key is admin-only and lives on the server. Non-admins
// see an explanation instead of a key field that does nothing.
async function saveAiKey() {
  const key = $('ai-key').value.trim();
  const msg = $('ai-key-msg');
  if (!me || me.role !== 'admin') {
    msg.textContent = 'ℹ️ Only the admin can set the shared AI key — ask A4CHAND to add it in the Admin panel.';
    msg.classList.remove('hidden');
    return;
  }
  try {
    await api('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: key }) });
    aiStatusCache = null; await loadAiStatus();
    msg.textContent = key
      ? '✅ Gemini key saved on the server (never shown again). Tap “Test key” to check it works.'
      : '✅ Gemini key removed — built-in AI still works';
    msg.classList.remove('hidden');
    $('ai-key').value = '';
    playSound('success');
  } catch (err) { toast('❌ ' + err.message); }
}
async function testAiKey() {
  const msg = $('ai-key-msg');
  msg.textContent = '⏳ Testing Gemini…';
  msg.classList.remove('hidden');
  try {
    const d = await api('/api/admin/ai/test', { method: 'POST', body: '{}' });
    msg.textContent = d.ok
      ? '✅ Gemini works! Test reply: ' + d.reply
      : '❌ ' + (d.error || 'Test failed') + (d.fix ? ' Fix: ' + d.fix : '');
    if (d.ok) playSound('success');
  } catch (err) { msg.textContent = '❌ ' + err.message; }
}
async function saveProfile() {
  try {
    const d = await api('/api/users/' + me.username, { method: 'PATCH', body: JSON.stringify({
      displayName: $('set-display').value.trim(), bio: $('set-bio').value.trim(),
    }) });
    me = d.user;
    $('me-label').textContent = '👤 ' + me.displayName + ' (@' + me.username + ')';
    const msg = $('settings-msg');
    msg.textContent = '✅ Profile saved'; msg.classList.remove('hidden');
    playSound('success');
  } catch (err) { toast('❌ ' + err.message); }
}
async function changePassword() {
  try {
    await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({
      oldPassword: $('pw-old').value, newPassword: $('pw-new').value,
    }) });
    const msg = $('settings-msg');
    msg.textContent = '✅ Password changed'; msg.classList.remove('hidden');
    $('pw-old').value = ''; $('pw-new').value = '';
    playSound('success');
  } catch (err) { toast('❌ ' + err.message); }
}

/* ================= admin panel ================= */
async function loadAdmin() {
  if (!me || me.role !== 'admin') return;
  const box = $('admin-list');
  box.innerHTML = '<p class="hint">Loading…</p>';
  try {
    // allSettled on purpose: one failing call (e.g. the AI status) must
    // never blank the whole admin panel — every section that loaded still
    // renders, and the failed one shows its own error.
    const results = await Promise.allSettled([
      api('/api/admin/users?status=pending'),
      api('/api/admin/users'),
      api('/api/admin/settings'),
      api('/api/admin/ai/status'),
    ]);
    const ok = (i) => (results[i].status === 'fulfilled' ? results[i].value : null);
    const failMsg = (i) => (results[i].status === 'rejected' ? ((results[i].reason && results[i].reason.message) || 'failed') : null);
    const pend = (ok(0) && ok(0).users) || [];
    const users = (ok(1) && ok(1).users) || [];
    const settings = (ok(2) && ok(2).settings) || { autoReply: '', welcomeMessage: '' };
    const aiStatus = ok(3) || { configured: false, source: 'unknown', model: 'gemini-2.0-flash', lastError: null };
    const failed = [0, 1, 2, 3].filter((i) => failMsg(i)).map((i) => ['pending users', 'all users', 'settings', 'AI status'][i] + ': ' + failMsg(i));
    box.innerHTML = (failed.length ? '<p class="error">⚠️ Some admin data failed to load — ' + esc(failed.join('; ')) + '. The sections below still work.</p>' : '') + `
      <div class="admin-section"><h4>⏳ Pending approvals (${pend.length})</h4>
        ${pend.length ? pend.map((u) => `
          <div class="admin-user"><img src="${avatarFor(u)}" class="avatar" style="width:36px;height:36px">
            <div class="grow"><b>${esc(u.displayName)}</b> <span class="status-pill pill-pending">PENDING</span><br>
            <span class="hint">@${esc(u.username)} • joined ${dateStr(u.createdAt)}</span></div>
            <button class="btn-primary small" style="width:auto;margin:0" onclick="approveUser('${esc(u.username)}')">✅ Approve</button>
            <button class="btn-danger small" style="width:auto;margin:0;padding:8px 10px" onclick="rejectUser('${esc(u.username)}')">✖ Reject</button>
          </div>`).join('') : '<p class="hint">No pending accounts. New signups will appear here.</p>'}
      </div>
      <div class="admin-section"><h4>✨ A4CHAND AI — Real AI (Google Gemini)</h4>
        <p class="hint" id="admin-ai-status">Status: ${aiStatus.configured ? '✅ Connected — Gemini ' + esc(aiStatus.model) + ' (key source: ' + esc(aiStatus.source) + ')' : '⚪ Not connected — A4CHAND AI uses built-in replies'}</p>
        ${aiStatus.lastError ? `<p class="error">⚠️ Last Gemini error (${aiStatus.lastError.status != null ? aiStatus.lastError.status : '?'}${aiStatus.lastError.reason ? ' • ' + esc(aiStatus.lastError.reason) : ''}): ${esc(aiStatus.lastError.message || '')}<br>${aiStatus.lastError.fix ? 'Fix: ' + esc(aiStatus.lastError.fix) : ''}</p>` : ''}
        <input id="admin-gemini-key" type="password" placeholder="Paste Gemini API key (free from Google AI Studio)" autocomplete="off" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:9px">
        <div class="row"><button class="btn-primary small" onclick="saveGeminiKey()">Save key</button>
        <button class="btn-ghost" onclick="testGeminiKey()">Test key</button>
        <button class="btn-ghost" onclick="clearGeminiKey()">Remove key</button></div>
        <p class="hint">Free key: Google AI Studio (aistudio.google.com) → Create API key. The key is stored only on the server and never shown to anyone — not even to you after saving. Without a key, the AI keeps working with built-in replies.</p>
        <div id="admin-ai-msg" class="ok hidden"></div>
      </div>
      <div class="admin-section"><h4>🤖 Auto-reply (sent when anyone messages you)</h4>
        <textarea id="admin-autoreply" rows="3" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:9px">${esc(settings.autoReply || '')}</textarea>
        <h4 style="margin-top:10px">👋 Welcome message (sent automatically when you approve a new user)</h4>
        <textarea id="admin-welcome" rows="3" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:9px">${esc(settings.welcomeMessage || '')}</textarea>
        <button class="btn-primary small" onclick="saveAutoReply()">Save auto-reply + welcome message</button>
      </div>
      <div class="admin-section"><h4>👥 All users (${users.length})</h4>
        ${users.map((u) => `
          <div class="admin-user"><img src="${avatarFor(u)}" class="avatar" style="width:36px;height:36px">
            <div class="grow"><b>${esc(u.displayName)}</b>${tick(u)}${u.banned ? ' <span class="status-pill pill-banned">BANNED</span>' : u.approved ? ' <span class="status-pill pill-approved">APPROVED</span>' : ' <span class="status-pill pill-pending">PENDING</span>'}<br>
            <span class="hint">@${esc(u.username)}${u.online ? ' • 🟢 online' : ''}</span></div>
            ${u.username !== me.username ? `
              <button class="btn-ghost" onclick="adminMessage('${esc(u.username)}')">💬 Message</button>
              ${u.banned
                ? `<button class="btn-ghost" onclick="unbanUser('${esc(u.username)}')">Unban</button>`
                : `<button class="btn-ghost" onclick="banUser('${esc(u.username)}')">⛔ Ban</button>`}
              <button class="btn-ghost" onclick="removeUser('${esc(u.username)}')">🗑 Remove</button>` : '<span class="hint">you</span>'}
          </div>`).join('')}
      </div>`;
  } catch (err) { box.innerHTML = '<p class="error">❌ ' + esc(err.message) + '</p>'; }
}
async function approveUser(username) {
  await api('/api/admin/users/' + encodeURIComponent(username) + '/approve', { method: 'POST', body: '{}' });
  playSound('success'); toast('✅ ' + username + ' approved — they can log in now');
  loadAdmin();
}
async function rejectUser(username) {
  if (!confirm('Reject and delete the account @' + username + '?')) return;
  await api('/api/admin/users/' + encodeURIComponent(username), { method: 'DELETE' });
  playSound('tap'); toast('✖ ' + username + ' rejected and removed');
  loadAdmin();
}
async function banUser(username) {
  if (!confirm('Ban @' + username + '? They will not be able to log in.')) return;
  await api('/api/admin/users/' + encodeURIComponent(username) + '/ban', { method: 'POST', body: '{}' });
  loadAdmin();
}
async function unbanUser(username) {
  await api('/api/admin/users/' + encodeURIComponent(username) + '/unban', { method: 'POST', body: '{}' });
  loadAdmin();
}
async function removeUser(username) {
  if (!confirm('Permanently remove @' + username + ' and their data?')) return;
  await api('/api/admin/users/' + encodeURIComponent(username), { method: 'DELETE' });
  loadAdmin();
}
async function saveGeminiKey() {
  const key = $('admin-gemini-key').value.trim();
  const msg = $('admin-ai-msg');
  try {
    await api('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: key }) });
    aiStatusCache = null; await loadAiStatus();
    msg.textContent = key ? '✅ Gemini key saved on the server (never shown again). Tap “Test key” to check it.' : '✅ Gemini key removed — built-in AI still works';
    msg.classList.remove('hidden');
    $('admin-gemini-key').value = '';
    playSound('success');
    refreshAdminAiStatus();
  } catch (err) { toast('❌ ' + err.message); }
}
async function testGeminiKey() {
  const msg = $('admin-ai-msg');
  msg.textContent = '⏳ Testing Gemini…';
  msg.classList.remove('hidden');
  try {
    const d = await api('/api/admin/ai/test', { method: 'POST', body: '{}' });
    msg.textContent = d.ok
      ? '✅ Gemini works! Test reply: ' + d.reply
      : '❌ ' + (d.error || 'Test failed') + (d.fix ? ' Fix: ' + d.fix : '');
    if (d.ok) playSound('success');
    refreshAdminAiStatus();
  } catch (err) { msg.textContent = '❌ ' + err.message; }
}
async function clearGeminiKey() {
  try {
    await api('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: '' }) });
    aiStatusCache = null; await loadAiStatus();
    toast('✅ Gemini key removed — built-in AI still works');
    refreshAdminAiStatus();
  } catch (err) { toast('❌ ' + err.message); }
}
async function saveAutoReply() {
  const text = $('admin-autoreply').value.trim();
  const welcome = $('admin-welcome').value.trim();
  await api('/api/admin/settings', { method: 'POST', body: JSON.stringify({ autoReply: text, welcomeMessage: welcome }) });
  playSound('success'); toast('✅ Auto-reply + welcome message saved');
}
async function adminMessage(username) {
  try {
    const { user } = await api('/api/users/' + encodeURIComponent(username));
    switchTab('chats');
    openChat({ kind: 'dm', chatId: chatIdFor(me.username, username), peer: username, user });
  } catch (err) { toast('❌ ' + err.message); }
}

/* ================= call history (v3) ================= */
async function loadCalls() {
  try {
    const d = await api('/api/calls');
    callHistory = d.calls || [];
    const missed = callHistory.filter((c) => c.status === 'missed').length;
    const bc = $('badge-calls');
    if (bc) { bc.textContent = missed; bc.classList.toggle('hidden', !missed); }
    const bm = $('badge-calls-mobile');
    if (bm) { bm.textContent = missed; bm.classList.toggle('hidden', !missed); }
    $('call-history').innerHTML = callHistory.length ? callHistory.map((c) => {
      const name = displayNameOf(null, savedNameFor(c.peer)) || c.peer;
      const icon = c.kind === 'video' ? '📹' : '📞';
      const dir = c.direction === 'outgoing' ? '↗' : '↙';
      const st = c.status === 'missed' ? '<span style="color:var(--red);font-weight:700">Missed call</span>'
        : c.status === 'declined' ? 'Declined' : (c.durationSec ? fmtDur(c.durationSec) : 'Call');
      return `<div class="list-item" onclick="callPeerByName('${esc(c.peer)}','${c.kind}')">
        <div class="avatar" style="display:flex;align-items:center;justify-content:center;font-size:20px">${icon}</div>
        <div class="li-body"><div class="li-name">${esc(name)}${c.peer === 'a4chand' ? tick({ verified: true }) : ''}</div>
        <div class="li-sub">${dir} ${st}</div></div>
        <div class="li-time">${dateStr(c.createdAt)}</div>
      </div>`;
    }).join('') : '<p class="hint" style="padding:10px">No calls yet. Call someone from their chat or from the people list below.</p>';
    $('call-users').innerHTML = contacts.length ? contacts.map((c) => `
      <div class="list-item">
        <img src="${avatarFor(c.user)}" class="avatar">
        <div class="li-body"><div class="li-name">${displayNameOf(c.user, c.displayName)}${tick(c.user)}</div>
        <div class="li-sub">@${esc(c.username)}</div></div>
        <button class="btn-ghost" onclick="callPeerByName('${esc(c.username)}','voice')">📞 Voice</button>
        <button class="btn-ghost" onclick="callPeerByName('${esc(c.username)}','video')">📹 Video</button>
      </div>`).join('') : '<p class="hint" style="padding:10px">No contacts yet. Search a username above (＋) to add someone.</p>';
  } catch (e) { /* calls load after login only */ }
}
async function logCall() {
  if (!callLog || callLog.logged) return;
  callLog.logged = true;
  const dur = callLog.status === 'completed' && callLog.connectedAt ? Math.round((Date.now() - callLog.connectedAt) / 1000) : 0;
  try {
    await api('/api/calls', { method: 'POST', body: JSON.stringify({
      peer: callLog.peer, kind: callLog.kind, direction: callLog.direction,
      status: callLog.status, durationSec: dur,
    }) });
  } catch (e) {}
  callLog = null;
  loadCalls();
}
async function callPeerByName(username, kind) {
  try {
    const { user } = await api('/api/users/' + encodeURIComponent(username));
    openChat({ kind: 'dm', chatId: chatIdFor(me.username, username), peer: username, user });
    startCall(kind || 'voice');
  } catch (err) { toast('❌ ' + err.message); }
}

/* ================= calls (WebRTC, Socket.IO signalling) ================= */
/* v2 fix — the v1 bug: the caller sent the SDP offer inside startCall, BEFORE
   the callee had accepted and created a PeerConnection, so the offer was
   dropped and no audio ever flowed. Now: invite -> ringing -> accept ->
   caller creates the PeerConnection + offer. Audio constraints use echo
   cancellation / noise suppression / auto gain, and voice calls use a
   dedicated <audio> element (a display:none <video> can be muted by the
   browser), with speaker/volume control. */
let pc = null, localStream = null, callPeer = null, callKind = 'voice', incomingFrom = null, incomingKind = 'voice';
let callTimerInt = null, callStartAt = 0, ringInt = null, speakerOn = true;
const ICE = { iceServers: [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
] };
const CALL_MEDIA = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false };
function makePC() {
  const p = new RTCPeerConnection(ICE);
  p.onicecandidate = (e) => { if (e.candidate && callPeer) socket.emit('call:signal', { to: callPeer, data: { ice: e.candidate } }); };
  p.ontrack = (e) => {
    const stream = e.streams[0];
    const audio = $('remote-audio');
    audio.srcObject = stream; audio.volume = speakerOn ? 1 : 0; audio.muted = false;
    audio.play().catch(() => {});
    if (callKind === 'video') { $('remote-video').srcObject = stream; $('remote-video').play().catch(() => {}); }
    $('call-status').textContent = '✅ Connected — ' + (callKind === 'video' ? 'video + audio live' : 'audio live');
  };
  p.onconnectionstatechange = () => {
    if (p.connectionState === 'connected') { $('call-status').textContent = '✅ Connected'; startCallTimer(); }
    if (p.connectionState === 'failed' || p.connectionState === 'disconnected') $('call-status').textContent = '⚠️ Connection weak — check network…';
  };
  return p;
}
async function getCallMedia(kind) {
  const c = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: kind === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false };
  return navigator.mediaDevices.getUserMedia(c);
}
function startRingTone() {
  stopRingTone();
  ringInt = setInterval(() => playSound('call'), 1200);
  playSound('call');
}
function stopRingTone() { if (ringInt) { clearInterval(ringInt); ringInt = null; } }
function startCallTimer() {
  if (callTimerInt) return;
  if (callLog) callLog.connectedAt = Date.now();
  callStartAt = Date.now();
  callTimerInt = setInterval(() => {
    const sec = Math.floor((Date.now() - callStartAt) / 1000);
    $('call-timer').textContent = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }, 1000);
}
function stopCallTimer() { if (callTimerInt) { clearInterval(callTimerInt); callTimerInt = null; } $('call-timer').textContent = ''; }
async function startCall(kind) {
  if (!activeChat || activeChat.kind !== 'dm') { toast('Voice/video calls are 1:1 — open a person\'s chat first.'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('❌ Calls need HTTPS + a browser with camera/mic support.'); return; }
  callPeer = activeChat.peer; callKind = kind;
  callLog = { peer: callPeer, kind, direction: 'outgoing', status: 'completed', connectedAt: null, logged: false };
  $('call-overlay').classList.remove('hidden');
  $('call-peer').textContent = 'Calling ' + (activeChat.user ? activeChat.user.displayName : callPeer) + '… (' + kind + ')';
  $('call-status').textContent = '📞 Calling…';
  $('voice-note').classList.toggle('hidden', kind !== 'voice');
  $('call-videos').style.display = kind === 'video' ? 'block' : 'none';
  $('cam-btn').style.display = kind === 'video' ? '' : 'none';
  startRingTone();
  socket.emit('call:invite', { to: callPeer, kind });
  // No offer yet — it is created in onCallAccepted, after the callee answers.
}
function onIncomingCall(from, kind) {
  incomingFrom = from; incomingKind = kind;
  callLog = { peer: from, kind, direction: 'incoming', status: 'missed', connectedAt: null, logged: false };
  $('incoming-text').textContent = '📞 Incoming ' + kind + ' call from ' + from;
  $('incoming-call').classList.remove('hidden');
  startRingTone();
  if (socket) socket.emit('call:ringing', { to: from });
  notify('📞 Incoming ' + kind + ' call', 'From ' + from + ' — tap to answer.', () => {});
}
async function acceptCall() {
  $('incoming-call').classList.add('hidden');
  stopRingTone();
  callPeer = incomingFrom; callKind = incomingKind;
  try {
    localStream = await getCallMedia(callKind);
  } catch (e) { toast('❌ Cannot access microphone/camera: ' + e.message + ' — allow mic/camera permission and try again.'); return; }
  setupLocalPreview();
  pc = makePC();
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  socket.emit('call:accept', { to: callPeer });
  if (callLog) callLog.status = 'completed';
  $('call-overlay').classList.remove('hidden');
  $('call-peer').textContent = 'In ' + callKind + ' call with ' + callPeer;
  $('call-status').textContent = '✅ Connected — waiting for audio…';
  $('voice-note').classList.toggle('hidden', callKind !== 'voice');
  $('call-videos').style.display = callKind === 'video' ? 'block' : 'none';
  $('cam-btn').style.display = callKind === 'video' ? '' : 'none';
  playSound('success');
}
function setupLocalPreview() {
  $('local-video').srcObject = localStream;
  $('local-video').style.display = callKind === 'video' ? 'block' : 'none';
  $('remote-video').style.display = callKind === 'video' ? 'block' : 'none';
}
function declineCall() {
  $('incoming-call').classList.add('hidden');
  if (callLog) { callLog.status = 'declined'; logCall(); }
  stopRingTone();
  if (incomingFrom) socket.emit('call:decline', { to: incomingFrom });
  incomingFrom = null;
}
async function onCallAccepted() {
  // Callee answered and has a PeerConnection ready — NOW create the offer.
  stopRingTone();
  $('call-status').textContent = '✅ Answered — connecting audio…';
  try {
    if (!localStream) localStream = await getCallMedia(callKind);
    setupLocalPreview();
    if (!pc) {
      pc = makePC();
      localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
    }
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: callKind === 'video' });
    await pc.setLocalDescription(offer);
    socket.emit('call:signal', { to: callPeer, data: { offer } });
  } catch (e) { toast('❌ Call failed: ' + e.message); endCallCleanup(); }
  playSound('success');
}
async function onCallSignal(from, data) {
  if (!pc || from !== callPeer) return;
  try {
    if (data.offer) {
      await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('call:signal', { to: callPeer, data: { answer } });
    } else if (data.answer) {
      await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
    } else if (data.ice) {
      await pc.addIceCandidate(new RTCIceCandidate(data.ice));
    }
  } catch (e) { console.warn('call signal error', e); }
}
function toggleMute() {
  if (!localStream) return;
  const track = localStream.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  $('mute-btn').textContent = track.enabled ? '🔇 Mute' : '🔊 Unmute';
  playSound('tap');
}
function toggleCamera() {
  if (!localStream) return;
  const track = localStream.getVideoTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  $('cam-btn').textContent = track.enabled ? '🎥 Camera' : '📷 Camera off';
  playSound('tap');
}
function toggleSpeaker() {
  speakerOn = !speakerOn;
  const audio = $('remote-audio');
  if (audio) { audio.volume = speakerOn ? 1 : 0; }
  $('speaker-btn').textContent = speakerOn ? '🔊 Speaker' : '🔈 Speaker off';
  playSound('tap');
}
function endCall() {
  if (callPeer) socket.emit('call:end', { to: callPeer });
  endCallCleanup();
}
function endCallCleanup() {
  if (callLog && callLog.connectedAt) callLog.status = 'completed';
  logCall();
  stopRingTone(); stopCallTimer();
  if (pc) { pc.close(); pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  $('remote-video').srcObject = null;
  $('local-video').srcObject = null;
  const audio = $('remote-audio'); if (audio) audio.srcObject = null;
  $('call-overlay').classList.add('hidden');
  callPeer = null;
}

/* ================= boot ================= */
(async function boot() {
  applyTheme(localStorage.getItem('a4chand_theme') || 'system');
  const st = $('sound-toggle'); if (st) st.checked = soundEnabled;
  if (!token) return; // show login screen
  try {
    // validate session + load my FRESH profile from the server (cross-device safe)
    const { user } = await api('/api/auth/me');
    enterApp(user);
  } catch (e) {
    token = ''; localStorage.removeItem('a4chand_token'); localStorage.removeItem('a4chand_me');
  }
})();
