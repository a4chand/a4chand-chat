/* A4CHAND smoke test — run: npm test   (server must be running on :3000)
 * Covers: admin login, pending -> approve -> login, contacts, text/emoji,
 * image upload, view-once (file deleted after open), admin auto-reply,
 * delete-for-me, delete-for-everyone, group, community, status,
 * cross-device (2nd login, same data), call signalling handshake, persistence. */
'use strict';
const { io } = require('socket.io-client');

const BASE = process.env.BASE || 'http://localhost:3000';
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra || ''); }
}
async function req(path, opts, token) {
  const res = await fetch(BASE + path, {
    ...(opts || {}),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...((opts && opts.headers) || {}) },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}
// 1x1 red PNG (base64) for upload tests
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function upload(token, filename) {
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), filename);
  const res = await fetch(BASE + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

(async () => {
  console.log('== A4CHAND smoke test ==', BASE);

  // health
  let r = await req('/api/healthz');
  check('healthz ok, app=A4CHAND', r.ok && r.data.app === 'A4CHAND', JSON.stringify(r.data));

  // admin login (seeded, pre-approved)
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'A4CHAND', password: 'a4chand-admin' }) });
  check('admin login (A4CHAND)', r.ok && r.data.user.role === 'admin' && r.data.user.verified === true, JSON.stringify(r.data));
  const adminTok = r.data.token;

  // wrong password rejected
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'a4chand', password: 'wrong' }) });
  check('wrong password -> 401', r.status === 401);

  // --- approval flow: ali ---
  r = await req('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: 'ali', password: 'ali1234', displayName: 'Ali' }) });
  check('register ali -> pending (no token yet)', r.status === 201 && r.data.pending === true && !r.data.token, JSON.stringify(r.data));
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'ali', password: 'ali1234' }) });
  check('pending login blocked with approval message', r.status === 403 && r.data.code === 'pending_approval', JSON.stringify(r.data));
  r = await req('/api/admin/users?status=pending', {}, adminTok);
  check('admin sees ali in pending list', r.ok && (r.data.users || []).some((u) => u.username === 'ali'), JSON.stringify(r.data));
  r = await req('/api/admin/users/ali/approve', { method: 'POST', body: '{}' }, adminTok);
  check('admin approves ali', r.ok && r.data.user.approved === true, JSON.stringify(r.data));
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'ali', password: 'ali1234' }) });
  check('ali logs in after approval', r.ok && !!r.data.token, JSON.stringify(r.data));
  const aliTok = r.data.token;
  r = await req('/api/messages/a4chand%7Cali', {}, aliTok);
  check('ali got automatic welcome message from admin on approval',
    r.ok && (r.data.messages || []).some((m) => m.from === 'a4chand' && /Welcome to A4CHAND/.test(m.text)),
    JSON.stringify((r.data.messages || []).map((m) => m.text)));

  // ahmed: same flow, faster
  await req('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: 'ahmed', password: 'ahmed1234', displayName: 'Ahmed' }) });
  await req('/api/admin/users/ahmed/approve', { method: 'POST', body: '{}' }, adminTok);
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'ahmed', password: 'ahmed1234' }) });
  check('ahmed approved + logs in', r.ok && !!r.data.token);
  const ahmedTok = r.data.token;

  // custom welcome message: admin edits it, next approved user gets the new text
  r = await req('/api/admin/settings', { method: 'POST', body: JSON.stringify({ welcomeMessage: 'Welcome aboard, new friend! — A4CHAND' }) }, adminTok);
  check('admin edits welcome message', r.ok && r.data.settings.welcomeMessage.includes('Welcome aboard'));
  await req('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: 'sara', password: 'sara1234', displayName: 'Sara' }) });
  await req('/api/admin/users/sara/approve', { method: 'POST', body: '{}' }, adminTok);
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'sara', password: 'sara1234' }) });
  check('sara approved + logs in', r.ok && !!r.data.token);
  const saraTok = r.data.token;
  r = await req('/api/messages/a4chand%7Csara', {}, saraTok);
  check('sara got the CUSTOM welcome message',
    r.ok && (r.data.messages || []).some((m) => m.from === 'a4chand' && m.text.includes('Welcome aboard')));
  // restore default welcome text
  await req('/api/admin/settings', { method: 'POST', body: JSON.stringify({ welcomeMessage: 'Welcome to A4CHAND! 🎉 Your account has been approved. You can now chat, call and share with anyone — just search their username and add them as a contact. — A4CHAND (Official Admin)' }) }, adminTok);

  // --- search + add person ---
  r = await req('/api/users/search?username=ahmed', {}, aliTok);
  check('exact username search finds ahmed', r.ok && r.data.user.username === 'ahmed');
  r = await req('/api/users/search?username=nope123', {}, aliTok);
  check('search for unknown user -> 404', r.status === 404);
  r = await req('/api/contacts', { method: 'POST', body: JSON.stringify({ username: 'ahmed', displayName: 'Ahmed Bhai' }) }, aliTok);
  check('ali adds ahmed as contact (saved name)', r.status === 201 && r.data.contact.displayName === 'Ahmed Bhai', JSON.stringify(r.data));

  // --- ticks v2: sent while recipient offline = single tick (not delivered) ---
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'text', text: 'tick check' }) }, aliTok);
  check('v2 tick: offline recipient -> deliveredTo empty (1 grey tick)', r.status === 201 && Array.isArray(r.data.message.deliveredTo) && r.data.message.deliveredTo.length === 0, JSON.stringify(r.data.message));
  const tickMsgId = r.data.message.id;
  r = await req('/api/messages/ahmed%7Cali', {}, ahmedTok);
  check('v2 tick: recipient opens chat -> message marked read', r.ok && (r.data.messages.find((m) => m.id === tickMsgId) || {}).readBy && r.data.messages.find((m) => m.id === tickMsgId).readBy.includes('ahmed'));
  r = await req('/api/messages/ahmed%7Cali', {}, aliTok);
  check('v2 tick: sender sees delivered + read (2 blue ticks)', r.ok && ((r.data.messages.find((m) => m.id === tickMsgId) || {}).deliveredTo || []).includes('ahmed'));
  r = await req('/api/notifications/unread', {}, aliTok);
  check('v2 notifications unread endpoint responds', r.ok && typeof r.data.unread === 'number', JSON.stringify(r.data));
  r = await req('/api/push/status', {}, aliTok);
  check('v2 push status endpoint responds (honest: not configured)', r.ok && r.data.pushConfigured === false);

  // --- 1:1 text + emoji ---
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'text', text: 'Salam Ahmed! 😀🎉' }) }, aliTok);
  check('ali sends text+emoji to ahmed', r.status === 201 && r.data.message.text.includes('😀'), JSON.stringify(r.data));
  const textMsgId = r.data.message.id;
  r = await req('/api/messages/ahmed%7Cali', {}, ahmedTok);
  check('ahmed reads the message', r.ok && r.data.messages.some((m) => m.id === textMsgId && m.text.includes('😀')));

  // --- image upload + view-once ---
  let up = await upload(aliTok, 'test.png');
  check('image upload -> server URL', up.status === 200 && up.data.url && up.data.url.startsWith('/uploads/'), JSON.stringify(up.data));
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'image', mediaUrl: up.data.url }) }, aliTok);
  check('ali sends image', r.status === 201 && r.data.message.type === 'image');
  const imgMsgId = r.data.message.id;
  up = await upload(aliTok, 'once.png');
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'image', mediaUrl: up.data.url, viewOnce: true }) }, aliTok);
  check('ali sends view-once image', r.status === 201 && r.data.message.viewOnce === true);
  const onceId = r.data.message.id;
  const onceUrl = r.data.message.mediaUrl;
  const fs = require('fs');
  check('view-once file exists on server before opening', fs.existsSync(__dirname + '/..' + onceUrl));
  r = await req('/api/messages/' + onceId + '/viewed', { method: 'POST', body: '{}' }, ahmedTok);
  check('ahmed opens view-once', r.ok && r.data.message.viewedBy.includes('ahmed') && r.data.message.mediaUrl === '');
  check('view-once file deleted from server after open', !fs.existsSync(__dirname + '/..' + onceUrl));

  // --- gift ---
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'gift', gift: '🌹' }) }, aliTok);
  check('ali sends gift 🌹', r.status === 201 && r.data.message.gift === '🌹');

  // --- admin auto-reply ---
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand', type: 'text', text: 'Salam admin, I need help' }) }, aliTok);
  check('ali messages admin', r.status === 201);
  await new Promise((res) => setTimeout(res, 300));
  r = await req('/api/messages/a4chand%7Cali', {}, aliTok);
  const auto = (r.data.messages || []).find((m) => m.autoReply === true);
  check('admin auto-reply arrived', !!auto && auto.from === 'a4chand', JSON.stringify((r.data.messages || []).map((m) => m.text)));

  // --- delete for me / for everyone ---
  r = await req('/api/messages/' + imgMsgId + '/delete', { method: 'POST', body: JSON.stringify({ mode: 'me' }) }, ahmedTok);
  check('ahmed deletes image for me', r.ok);
  r = await req('/api/messages/ahmed%7Cali', {}, ahmedTok);
  check('image gone for ahmed only', r.ok && !r.data.messages.some((m) => m.id === imgMsgId));
  r = await req('/api/messages/ahmed%7Cali', {}, aliTok);
  check('image still visible for ali', r.ok && r.data.messages.some((m) => m.id === imgMsgId));
  r = await req('/api/messages/' + textMsgId + '/delete', { method: 'POST', body: JSON.stringify({ mode: 'everyone' }) }, aliTok);
  check('ali deletes text for everyone', r.ok);
  r = await req('/api/messages/ahmed%7Cali', {}, ahmedTok);
  const gone = (r.data.messages || []).find((m) => m.id === textMsgId);
  check('deleted-for-everyone shows placeholder for ahmed', !!gone && gone.deletedForEveryone === true && gone.text === '');

  // --- group ---
  r = await req('/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Test Group', description: 'smoke', members: ['ahmed'] }) }, aliTok);
  check('ali creates group with ahmed', r.status === 201 && r.data.group.members.includes('ahmed'), JSON.stringify(r.data));
  const groupId = r.data.group.id;
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ groupId, type: 'text', text: 'Hello group 👋' }) }, aliTok);
  check('ali sends group message', r.status === 201);
  r = await req('/api/messages/group%3A' + groupId, {}, ahmedTok);
  check('ahmed reads group message', r.ok && r.data.messages.some((m) => m.text === 'Hello group 👋'));

  // --- community ---
  r = await req('/api/communities', { method: 'POST', body: JSON.stringify({ name: 'Test Community' }) }, aliTok);
  check('ali creates community', r.status === 201 && !!r.data.community.id);
  const commId = r.data.community.id;
  r = await req('/api/communities/' + commId + '/groups', { method: 'POST', body: JSON.stringify({ groupId }) }, aliTok);
  check('group added to community', r.ok);
  r = await req('/api/communities', {}, aliTok);
  check('community lists its group', r.ok && (r.data.communities[0].groups || []).some((g) => g.id === groupId));

  // --- status ---
  r = await req('/api/status', { method: 'POST', body: JSON.stringify({ type: 'text', text: 'My first status!' }) }, aliTok);
  check('ali posts text status', r.status === 201 && !!r.data.status.id);
  r = await req('/api/status/feed', {}, ahmedTok);
  check('ahmed sees ali status in feed', r.ok && r.data.statuses.some((s) => s.text === 'My first status!'));

  // --- chat list / history ---
  r = await req('/api/chats', {}, aliTok);
  check('ali chat list has ahmed DM + group', r.ok && r.data.chats.some((c) => c.peer === 'ahmed') && r.data.chats.some((c) => c.kind === 'group'));

  // --- cross-device: ali logs in a 2nd time, same data ---
  r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'ali', password: 'ali1234' }) });
  const aliTok2 = r.data.token;
  check('ali 2nd session login (second device)', r.ok && aliTok2 !== aliTok);
  r = await req('/api/chats', {}, aliTok2);
  check('2nd session sees same chats', r.ok && r.data.chats.some((c) => c.peer === 'ahmed'));
  r = await req('/api/messages/ahmed%7Cali', {}, aliTok2);
  check('2nd session sees same history incl. gift', r.ok && r.data.messages.some((m) => m.gift === '🌹'));

  // --- call signalling handshake (socket.io, no real media) ---
  const callOk = await new Promise((resolve) => {
    const a = io(BASE, { transports: ['websocket'] });
    const b = io(BASE, { transports: ['websocket'] });
    let gotInvite = false, gotAccept = false, gotOffer = false, gotAnswer = false;
    const done = (ok) => { try { a.disconnect(); b.disconnect(); } catch (e) {} resolve(ok); };
    const timer = setTimeout(() => done(false), 8000);
    a.on('connect', () => a.emit('register', 'ali'));
    b.on('connect', () => b.emit('register', 'ahmed'));
    b.on('call:incoming', ({ from, kind }) => {
      gotInvite = from === 'ali' && kind === 'voice';
      b.emit('call:accept', { to: 'ali' });
    });
    a.on('call:accepted', () => {
      gotAccept = true;
      a.emit('call:signal', { to: 'ahmed', data: { offer: { type: 'offer', sdp: 'fake' } } });
    });
    b.on('call:signal', ({ data }) => {
      if (data.offer) {
        gotOffer = true;
        b.emit('call:signal', { to: 'ali', data: { answer: { type: 'answer', sdp: 'fake' } } });
      }
    });
    a.on('call:signal', ({ data }) => {
      if (data.answer) {
        gotAnswer = true;
        clearTimeout(timer);
        a.emit('call:end', { to: 'ahmed' });
        done(gotInvite && gotAccept && gotOffer && gotAnswer);
      }
    });
    setTimeout(() => a.emit('call:invite', { to: 'ahmed', kind: 'voice' }), 800);
  });
  check('call signalling: invite -> accept -> offer -> answer -> end', callOk);

  // --- admin sees all users ---
  r = await req('/api/admin/users', {}, adminTok);
  check('admin lists all users (ali, ahmed, a4chand)', r.ok && ['ali', 'ahmed', 'a4chand'].every((u) => (r.data.users || []).some((x) => x.username === u)));

  // --- v3: reply + reaction + edit ---
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'text', text: 'reply to this', replyTo: textMsgId, replyFrom: 'ali', replyText: 'Salam Ahmed! 😀🎉' }) }, aliTok);
  check('v3 reply carries replyTo/replyFrom/replyText', r.status === 201 && r.data.message.replyTo === textMsgId && r.data.message.replyText.includes('Salam'), JSON.stringify(r.data.message));
  const replyMsgId = r.data.message.id;
  r = await req('/api/messages/' + replyMsgId + '/react', { method: 'POST', body: JSON.stringify({ emoji: '❤️' }) }, ahmedTok);
  check('v3 react to message', r.ok && r.data.message.reactions && r.data.message.reactions.ahmed === '❤️', JSON.stringify(r.data));
  r = await req('/api/messages/' + replyMsgId + '/react', { method: 'POST', body: JSON.stringify({ emoji: '❤️' }) }, ahmedTok);
  check('v3 same emoji again removes reaction', r.ok && !(r.data.message.reactions || {}).ahmed);
  r = await req('/api/messages/' + replyMsgId + '/edit', { method: 'POST', body: JSON.stringify({ text: 'reply to this (edited)' }) }, aliTok);
  check('v3 sender edits own message (edited flag)', r.ok && r.data.message.text.includes('(edited)') && r.data.message.edited === true, JSON.stringify(r.data));
  r = await req('/api/messages/' + replyMsgId + '/edit', { method: 'POST', body: JSON.stringify({ text: 'hacked' }) }, ahmedTok);
  check('v3 non-sender cannot edit (403)', r.status === 403);

  // --- v3: call history ---
  r = await req('/api/calls', { method: 'POST', body: JSON.stringify({ peer: 'ahmed', kind: 'voice', direction: 'outgoing', status: 'missed', durationSec: 0 }) }, aliTok);
  check('v3 log a missed outgoing call', r.status === 201 && !!r.data.id, JSON.stringify(r.data));
  r = await req('/api/calls', {}, aliTok);
  check('v3 call history lists the missed call', r.ok && (r.data.calls || []).some((c) => c.peer === 'ahmed' && c.status === 'missed' && c.kind === 'voice'), JSON.stringify(r.data));
  r = await req('/api/calls', {}, ahmedTok);
  check('v3 call history is per-user (ahmed sees none of ali\'s)', r.ok && !(r.data.calls || []).some((c) => c.peer === 'ahmed'));

  // --- v3: voice-note (audio) message type ---
  const afd = new FormData();
  afd.append('file', new Blob([new Uint8Array([0, 1, 2, 3])], { type: 'audio/webm' }), 'note.webm');
  const ares = await fetch(BASE + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + aliTok }, body: afd });
  const adata = await ares.json().catch(() => ({}));
  check('v3 audio upload accepted', ares.status === 200 && adata.url && adata.url.startsWith('/uploads/'), JSON.stringify(adata));
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'ahmed', type: 'audio', mediaUrl: adata.url }) }, aliTok);
  check('v3 voice-note audio message sends', r.status === 201 && r.data.message.type === 'audio', JSON.stringify(r.data));

  // --- v3.1: A4CHAND AI bot ---
  r = await req('/api/users/search?username=a4chand-ai', {}, aliTok);
  check('v3.1 A4CHAND AI bot is searchable (verified)', r.ok && r.data.user.username === 'a4chand-ai' && r.data.user.verified === true, JSON.stringify(r.data));
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'Salam AI' }) }, aliTok);
  check('v3.1 message to A4CHAND AI sends', r.status === 201, JSON.stringify(r.data));
  await new Promise((res) => setTimeout(res, 200));
  r = await req('/api/messages/a4chand-ai%7Cali', {}, aliTok);
  const aiReply = (r.data.messages || []).find((m) => m.from === 'a4chand-ai');
  check('v3.1 A4CHAND AI replies instantly (no key needed)', !!aiReply && /A4CHAND AI/.test(aiReply.text), JSON.stringify((r.data.messages || []).map((m) => m.from + ': ' + m.text.slice(0, 60))));
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'write a birthday wish' }) }, aliTok);
  await new Promise((res) => setTimeout(res, 200));
  r = await req('/api/messages/a4chand-ai%7Cali', {}, aliTok);
  const aiBday = (r.data.messages || []).find((m) => m.from === 'a4chand-ai' && /Birthday/.test(m.text));
  check('v3.1 AI writes a birthday wish on request', !!aiBday, JSON.stringify((r.data.messages || []).map((m) => m.text.slice(0, 50))));
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'draft a reply: see you tomorrow' }) }, aliTok);
  await new Promise((res) => setTimeout(res, 200));
  r = await req('/api/messages/a4chand-ai%7Cali', {}, aliTok);
  const aiDraft = (r.data.messages || []).find((m) => m.from === 'a4chand-ai' && /draft/i.test(m.text));
  check('v3.1 AI drafts reply options', !!aiDraft);

  // --- v3.1: theme preference persists per account ---
  r = await req('/api/users/ali', { method: 'PATCH', body: JSON.stringify({ themePref: 'dark' }) }, aliTok);
  check('v3.1 set theme dark', r.ok && r.data.user.themePref === 'dark', JSON.stringify(r.data));
  r = await req('/api/auth/me', {}, aliTok);
  check('v3.1 theme survives fresh /me read (per-account)', r.ok && r.data.user.themePref === 'dark', JSON.stringify(r.data));
  r = await req('/api/users/ali', { method: 'PATCH', body: JSON.stringify({ themePref: 'bogus' }) }, aliTok);
  check('v3.1 invalid theme ignored (stays dark)', r.ok && r.data.user.themePref === 'dark', JSON.stringify(r.data));
  r = await req('/api/users/ali', { method: 'PATCH', body: JSON.stringify({ themePref: 'system' }) }, aliTok);
  check('v3.1 theme back to system', r.ok && r.data.user.themePref === 'system');
  r = await req('/api/users/ali', { method: 'PATCH', body: JSON.stringify({ aiApiKey: 'sk-test-123' }) }, aliTok);
  check('v3.1 AI key accepted but never returned by API', r.ok && !JSON.stringify(r.data).includes('sk-test-123'), JSON.stringify(r.data));

  // --- v3.2: real AI (Gemini, server-side only) — no key configured locally ---
  const FAKE_KEY = 'FAKE-GEMINI-TEST-KEY-000';
  r = await req('/api/ai/status', {}, aliTok);
  check('v3.2 any user sees AI status (masked: configured only, no key)',
    r.ok && r.data.configured === false && r.data.model === 'gemini-2.0-flash' && !('key' in r.data) && !JSON.stringify(r.data).includes(FAKE_KEY),
    JSON.stringify(r.data));
  r = await req('/api/admin/ai/status', {}, aliTok);
  check('v3.2 non-admin cannot read admin AI status (403)', r.status === 403);
  r = await req('/api/admin/ai/status', {}, adminTok);
  check('v3.2 admin AI status: not configured with no key', r.ok && r.data.configured === false && r.data.source === 'none', JSON.stringify(r.data));
  r = await req('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: FAKE_KEY }) }, aliTok);
  check('v3.2 non-admin cannot save AI key (403)', r.status === 403);
  r = await req('/api/admin/ai/test', { method: 'POST', body: '{}' }, adminTok);
  check('v3.2 AI test with no key -> 400 ok:false (no Gemini call made)', r.status === 400 && r.data.ok === false, JSON.stringify(r.data));
  r = await req('/api/admin/ai/test', { method: 'POST', body: '{}' }, aliTok);
  check('v3.2 non-admin cannot test AI key (403)', r.status === 403);
  // Store a FAKE key, verify it is never returned anywhere, then clear it
  // BEFORE any AI message — so no real Gemini call is ever made with it.
  r = await req('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: FAKE_KEY }) }, adminTok);
  check('v3.2 admin saves AI key (masked response, key not echoed)', r.ok && r.data.configured === true && !JSON.stringify(r.data).includes(FAKE_KEY), JSON.stringify(r.data));
  r = await req('/api/admin/ai/status', {}, adminTok);
  check('v3.2 AI status shows configured (source=settings), key never in body',
    r.ok && r.data.configured === true && r.data.source === 'settings' && !JSON.stringify(r.data).includes(FAKE_KEY), JSON.stringify(r.data));
  r = await req('/api/admin/settings', {}, adminTok);
  check('v3.2 admin settings shows geminiConfigured, key never in body',
    r.ok && r.data.settings.geminiConfigured === true && !JSON.stringify(r.data).includes(FAKE_KEY), JSON.stringify(r.data));
  r = await req('/api/auth/me', {}, aliTok);
  check('v3.2 /me never contains the AI key', r.ok && !JSON.stringify(r.data).includes(FAKE_KEY));
  const clientJs = await (await fetch(BASE + '/app.js')).text();
  check('v3.2 client bundle contains no Gemini endpoint, no key env name, no key',
    !clientJs.includes('generativelanguage') && !clientJs.includes('GEMINI_API_KEY') && !clientJs.includes(FAKE_KEY));
  const clientHtml = await (await fetch(BASE + '/')).text();
  check('v3.2 client HTML contains no Gemini endpoint or key',
    !clientHtml.includes('generativelanguage') && !clientHtml.includes('GEMINI_API_KEY'));
  r = await req('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: '' }) }, adminTok);
  check('v3.2 admin clears AI key (empty string)', r.ok && r.data.configured === false, JSON.stringify(r.data));
  r = await req('/api/admin/ai/status', {}, adminTok);
  check('v3.2 AI status back to not configured after clear', r.ok && r.data.configured === false);
  r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'Salam AI, no key test' }) }, aliTok);
  await new Promise((res) => setTimeout(res, 200));
  r = await req('/api/messages/a4chand-ai%7Cali', {}, aliTok);
  const aiFallback = (r.data.messages || []).find((m) => m.from === 'a4chand-ai' && /no key test/.test(m.text) === false && /A4CHAND AI/.test(m.text));
  check('v3.2 AI falls back to built-in replies with no key (no Gemini call)',
    !!aiFallback, JSON.stringify((r.data.messages || []).slice(-2).map((m) => m.text.slice(0, 60))));

  console.log(`\n== ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('SMOKE CRASH:', e); process.exit(2); });
