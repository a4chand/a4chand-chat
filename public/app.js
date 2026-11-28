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
let notifOn = true;

/* ================= sounds (WebAudio, built-in, no files) ================= */
let audioCtx = null;
let soundEnabled = localStorage.getItem('a4chand_sound') !== 'off';
function ac() {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, dur, type, vol, when) {
  if (!soundEnabled) return;
  const ctx = ac(); if (!ctx) return;
  const t = ctx.currentTime + (when || 0);
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol || 0.12, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(ctx.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
function playSound(name) {
  if (!soundEnabled) return;
  try {
    if (name === 'tap') tone(620, 0.06, 'sine', 0.08);
    else if (name === 'open') { tone(520, 0.07, 'sine', 0.09); tone(760, 0.08, 'sine', 0.08, 0.06); }
    else if (name === 'send') { tone(880, 0.07, 'sine', 0.1); tone(1170, 0.09, 'sine', 0.1, 0.07); }
    else if (name === 'receive') { tone(700, 0.09, 'sine', 0.1); tone(940, 0.11, 'sine', 0.1, 0.09); }
    else if (name === 'gift') { tone(660, 0.08, 'triangle', 0.12); tone(880, 0.08, 'triangle', 0.12, 0.08); tone(1320, 0.12, 'triangle', 0.12, 0.16); }
    else if (name === 'call') { tone(950, 0.12, 'sine', 0.12); tone(950, 0.12, 'sine', 0.12, 0.2); tone(950, 0.12, 'sine', 0.12, 0.4); }
    else if (name === 'success') { tone(523, 0.09, 'sine', 0.1); tone(659, 0.09, 'sine', 0.1, 0.08); tone(784, 0.14, 'sine', 0.1, 0.16); }
    else if (name === 'error') tone(220, 0.15, 'sawtooth', 0.06);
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
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="48" fill="#6d28d9"/><text x="48" y="64" font-size="46" text-anchor="middle" fill="#fff" font-family="Arial" font-weight="bold">${letter}</text></svg>`);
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
function notify(title, body, onclick) {
  toast(title + ': ' + body, onclick);
  if (!notifOn) return;
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try { const n = new Notification(title, { body, icon: '/logo.svg' }); if (onclick) n.onclick = () => { window.focus(); onclick(); n.close(); }; } catch (e) {}
  }
}
function toggleNotifs() {
  if (!('Notification' in window)) { toast('Browser notifications are not supported here.'); return; }
  if (Notification.permission === 'granted') {
    notifOn = !notifOn;
    toast(notifOn ? 'Notifications turned ON' : 'Notifications turned OFF (in-app toasts still show)');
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
  connectSocket();
  await loadAll();
  playSound('success');
}
async function loadAll() {
  await Promise.all([loadChats(), loadContacts(), loadGroups(), loadCommunities(), loadStatusFeed()]);
  if (me.role === 'admin') loadAdmin();
}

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
  socket.on('presence', () => { loadChats(); if (activeChat) renderChatHeader(); });
  socket.on('status:new', () => loadStatusFeed());
  socket.on('group:updated', () => { loadGroups(); loadChats(); });
  socket.on('approved', () => toast('✅ Your account was approved by A4CHAND — you can log in now!'));
  socket.on('banned', () => { toast('⛔ Your account was banned by the admin.'); setTimeout(doLogout, 2000); });
  socket.on('removed', () => { toast('⛔ Your account was removed by the admin.'); setTimeout(doLogout, 2000); });
  socket.on('call:incoming', ({ from, kind }) => onIncomingCall(from, kind));
  socket.on('call:accepted', () => onCallAccepted());
  socket.on('call:declined', () => { toast('📵 Call declined'); endCallCleanup(); });
  socket.on('call:ended', () => { toast('📵 Call ended'); endCallCleanup(); });
  socket.on('call:signal', ({ from, data }) => onCallSignal(from, data));
}
function onIncomingMessage(m) {
  const isActive = activeChat && activeChat.chatId === m.chatId;
  if (isActive) {
    activeMessages.push(m);
    renderMessages();
    api('/api/messages/' + encodeURIComponent(m.chatId), {}).catch(() => {});
    playSound('receive');
  } else {
    playSound('receive');
    const senderName = m.from === 'a4chand' ? 'A4CHAND ✔' : m.from;
    const preview = m.type === 'text' ? m.text : (m.type === 'gift' ? '🎁 sent a gift' : (m.viewOnce ? '👁️ view-once ' + m.type : '📎 ' + m.type));
    notify('💬 ' + senderName, preview.slice(0, 80), () => openChatById(m.chatId));
  }
  loadChats();
}

/* ================= tabs ================= */
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  ['chats', 'status', 'groups', 'communities', 'contacts', 'admin', 'settings'].forEach((n) =>
    $('panel-' + n).classList.toggle('hidden', n !== name));
  playSound('open');
  if (name === 'admin') loadAdmin();
  if (name === 'status') loadStatusFeed();
}

/* ================= search + add person ================= */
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
  $('chat-list').innerHTML = chats.length ? chats.map((c) => {
    const isGroup = c.kind === 'group';
    const name = isGroup ? c.group.name : displayNameOf(c.user, savedNameFor(c.peer));
    const sub = lastPreview(c.lastMessage);
    return `<div class="list-item ${activeChat && activeChat.chatId === c.chatId ? 'active' : ''}" onclick="openChatById('${esc(c.chatId)}')">
      <img src="${isGroup ? (c.group.avatarUrl || defaultGroupAvatar(c.group.name)) : avatarFor(c.user)}" class="avatar">
      <div class="li-body"><div class="li-name">${isGroup ? '👥 ' + esc(name) : esc(name) + tick(c.user) + adminTag(c.user)}</div>
      <div class="li-sub">${esc(sub)}</div></div>
      <div style="text-align:right">${c.lastMessage ? `<div class="li-time">${timeStr(c.lastMessage.createdAt)}</div>` : ''}
      ${c.unread ? `<span class="unread-dot">${c.unread}</span>` : ''}</div>
    </div>`;
  }).join('') : '<p class="hint" style="padding:10px">No chats yet. Search a username above (＋) to add a person and start chatting.</p>';
}
function savedNameFor(username) {
  const c = contacts.find((x) => x.username === username);
  return c ? c.displayName : null;
}
function defaultGroupAvatar(name) {
  const letter = (name || 'G')[0].toUpperCase();
  return 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="48" fill="#0d9488"/><text x="48" y="64" font-size="46" text-anchor="middle" fill="#fff" font-family="Arial" font-weight="bold">${letter}</text></svg>`);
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
  activeChat = chat;
  $('empty-state').classList.add('hidden');
  $('chat-view').classList.remove('hidden');
  renderChatHeader();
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
    $('chat-sub').textContent = u ? ('@' + u.username + (u.online ? ' • 🟢 online' : (u.lastSeen ? ' • last seen ' + dateStr(u.lastSeen) : ''))) : '';
  }
}
async function loadMessages() {
  if (!activeChat) return;
  const d = await api('/api/messages/' + encodeURIComponent(activeChat.chatId));
  activeMessages = d.messages || [];
  renderMessages();
  loadChats();
}
function renderMessages() {
  const box = $('messages');
  box.innerHTML = activeMessages.map((m) => {
    const mine = m.from === me.username;
    const senderName = activeChat.kind === 'group' && !mine ? esc(m.from) : '';
    if (m.deletedForEveryone) {
      return `<div class="msg ${mine ? 'me' : 'them'} deleted">🚫 This message was deleted<div class="meta">${timeStr(m.createdAt)}</div></div>`;
    }
    let body = '';
    if (m.type === 'text') body = esc(m.text);
    else if (m.type === 'gift') body = `<div class="gift-big">${esc(m.gift)}</div><div class="gift-label">🎁 Gift sent</div>${m.text ? esc(m.text) : ''}`;
    else if (m.viewOnce) {
      const viewed = (m.viewedBy || []).length > 0;
      if (viewed) body = '👁️ Viewed once — disappeared';
      else if (mine) body = mediaHtml(m) + '<div class="meta">👁️ view-once • not opened yet</div>';
      else body = `<button class="view-once-cover" onclick="openViewOnce('${m.id}')">👁️<br>View once ${m.type}<br><small>tap to open — disappears after</small></button>`;
    } else body = mediaHtml(m) + (m.text ? '<div>' + esc(m.text) + '</div>' : '');
    return `<div class="msg ${mine ? 'me' : 'them'}">
      ${senderName ? `<div class="sender">${senderName}</div>` : ''}
      ${body}
      <div class="meta">${timeStr(m.createdAt)}${mine ? ' ✓✓' : ''}${m.autoReply ? ' • auto-reply' : ''}</div>
      <button class="del-btn" onclick="askDelete('${m.id}', ${mine})">🗑 Delete</button>
    </div>`;
  }).join('');
  box.scrollTop = box.scrollHeight;
}
function mediaHtml(m) {
  if (m.type === 'image') return `<img class="chat-media" src="${esc(m.mediaUrl)}" alt="image">`;
  if (m.type === 'video') return `<video class="chat-media" src="${esc(m.mediaUrl)}" controls preload="metadata"></video>`;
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
  if (!activeChat || activeChat.kind !== 'dm' || !socket) return;
  socket.emit('typing', { to: activeChat.peer, isTyping: true });
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => socket.emit('typing', { to: activeChat.peer, isTyping: false }), 1500);
}
async function sendText() {
  const inp = $('msg-input');
  const text = inp.value.trim();
  if (!text || !activeChat) return;
  inp.value = '';
  await sendMessage({ type: 'text', text });
}
async function sendMessage(payload) {
  if (!activeChat) return;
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
async function sendMedia(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !activeChat) return;
  const kind = file.type.startsWith('image/') ? 'image' : 'video';
  const fd = new FormData();
  fd.append('file', file);
  try {
    toast('⬆️ Uploading ' + kind + '…');
    const res = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Upload failed');
    await sendMessage({ type: kind, mediaUrl: d.url, viewOnce: $('view-once').checked });
    $('view-once').checked = false;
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
    el.innerHTML = GIFTS.map(([e, label]) => `<button class="gift-opt" onclick="sendGift('${e}')"><span>${e}</span>${label}</button>`).join('');
  }
  el.classList.remove('hidden');
  playSound('open');
}
function insertEmoji(e) {
  $('msg-input').value += e;
  $('msg-input').focus();
  $('emoji-picker').classList.add('hidden');
}
function sendGift(emoji) {
  $('gift-picker').classList.add('hidden');
  sendMessage({ type: 'gift', gift: emoji });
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
    const [pending, all, settings] = await Promise.all([
      api('/api/admin/users?status=pending'),
      api('/api/admin/users'),
      api('/api/admin/settings'),
    ]);
    const pend = pending.users || [];
    const users = all.users || [];
    box.innerHTML = `
      <div class="admin-section"><h4>⏳ Pending approvals (${pend.length})</h4>
        ${pend.length ? pend.map((u) => `
          <div class="admin-user"><img src="${avatarFor(u)}" class="avatar" style="width:36px;height:36px">
            <div class="grow"><b>${esc(u.displayName)}</b> <span class="status-pill pill-pending">PENDING</span><br>
            <span class="hint">@${esc(u.username)} • joined ${dateStr(u.createdAt)}</span></div>
            <button class="btn-primary small" style="width:auto;margin:0" onclick="approveUser('${esc(u.username)}')">✅ Approve</button>
            <button class="btn-danger small" style="width:auto;margin:0;padding:8px 10px" onclick="rejectUser('${esc(u.username)}')">✖ Reject</button>
          </div>`).join('') : '<p class="hint">No pending accounts. New signups will appear here.</p>'}
      </div>
      <div class="admin-section"><h4>🤖 Auto-reply (sent when anyone messages you)</h4>
        <textarea id="admin-autoreply" rows="3" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:9px">${esc(settings.settings.autoReply || '')}</textarea>
        <h4 style="margin-top:10px">👋 Welcome message (sent automatically when you approve a new user)</h4>
        <textarea id="admin-welcome" rows="3" style="width:100%;padding:9px;border:1px solid var(--line);border-radius:9px">${esc(settings.settings.welcomeMessage || '')}</textarea>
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

/* ================= calls (WebRTC, Socket.IO signalling) ================= */
let pc = null, localStream = null, callPeer = null, callKind = 'voice', incomingFrom = null, incomingKind = 'voice';
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
function makePC() {
  const p = new RTCPeerConnection(ICE);
  p.onicecandidate = (e) => { if (e.candidate && callPeer) socket.emit('call:signal', { to: callPeer, data: { ice: e.candidate } }); };
  p.ontrack = (e) => { $('remote-video').srcObject = e.streams[0]; };
  return p;
}
async function startCall(kind) {
  if (!activeChat || activeChat.kind !== 'dm') { toast('Voice/video calls are 1:1 — open a person\'s chat first.'); return; }
  callPeer = activeChat.peer; callKind = kind;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === 'video' });
  } catch (e) { toast('❌ Cannot access microphone/camera: ' + e.message); return; }
  $('local-video').srcObject = localStream;
  $('local-video').style.display = kind === 'video' ? 'block' : 'none';
  $('remote-video').style.display = kind === 'video' ? 'block' : 'none';
  pc = makePC();
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  socket.emit('call:invite', { to: callPeer, kind });
  socket.emit('call:signal', { to: callPeer, data: { offer } });
  $('call-overlay').classList.remove('hidden');
  $('call-peer').textContent = 'Calling ' + (activeChat.user ? activeChat.user.displayName : callPeer) + '… (' + kind + ')';
  $('call-status').textContent = '📞 Calling…';
  playSound('call');
}
function onIncomingCall(from, kind) {
  incomingFrom = from; incomingKind = kind;
  $('incoming-text').textContent = '📞 Incoming ' + kind + ' call from ' + from;
  $('incoming-call').classList.remove('hidden');
  playSound('call');
}
async function acceptCall() {
  $('incoming-call').classList.add('hidden');
  callPeer = incomingFrom; callKind = incomingKind;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: callKind === 'video' });
  } catch (e) { toast('❌ Cannot access microphone/camera: ' + e.message); return; }
  $('local-video').srcObject = localStream;
  $('local-video').style.display = callKind === 'video' ? 'block' : 'none';
  $('remote-video').style.display = callKind === 'video' ? 'block' : 'none';
  pc = makePC();
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  socket.emit('call:accept', { to: callPeer });
  $('call-overlay').classList.remove('hidden');
  $('call-peer').textContent = 'In ' + callKind + ' call with ' + callPeer;
  $('call-status').textContent = '✅ Connected';
  playSound('success');
}
function declineCall() {
  $('incoming-call').classList.add('hidden');
  if (incomingFrom) socket.emit('call:decline', { to: incomingFrom });
  incomingFrom = null;
}
async function onCallAccepted() {
  $('call-status').textContent = '✅ Connected';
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
function endCall() {
  if (callPeer) socket.emit('call:end', { to: callPeer });
  endCallCleanup();
}
function endCallCleanup() {
  if (pc) { pc.close(); pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  $('remote-video').srcObject = null;
  $('local-video').srcObject = null;
  $('call-overlay').classList.add('hidden');
  callPeer = null;
}

/* ================= boot ================= */
(async function boot() {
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
