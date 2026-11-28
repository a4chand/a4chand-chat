/* A4CHAND AI — Gemini-path test with a LOCAL MOCK, never Google.
 * Run: npm run test:ai   (starts its own server on :3101 + a mock Gemini)
 * Proves, without any real key or network call to Google:
 *  - server calls Gemini (mock) with the key server-side only
 *  - the mock sees the Drive-link + attachment context in the prompt
 *  - AI replies come from Gemini when it works, and fall back to the
 *    built-in replies when Gemini is down
 *  - the key never appears in any API response or client file
 * The mock key 'mock-key-xyz-123' is fake and local-only. */
'use strict';
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const BASE = process.env.BASE || 'http://localhost:3101';
const MOCK_KEY = 'mock-key-xyz-123';
const MOCK_REPLY = 'MOCKED GEMINI REPLY: here is your plan.';
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra || ''); }
}
async function req(pathname, opts, token) {
  const res = await fetch(BASE + pathname, {
    ...(opts || {}),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...((opts && opts.headers) || {}) },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('== A4CHAND AI mock-Gemini test ==', BASE);

  // ---- local mock Gemini: records every request, answers canned text ----
  const seen = []; // { url, body }
  let mockUp = true;
  let mockOverride = null; // (rq, rs, body) => true when it answered
  const mock = http.createServer((rq, rs) => {
    let buf = '';
    rq.on('data', (c) => { buf += c; });
    rq.on('end', () => {
      let body = {};
      try { body = JSON.parse(buf || '{}'); } catch (e) {}
      seen.push({ url: rq.url, body });
      if (mockOverride && mockOverride(rq, rs, body)) return;
      if (!mockUp) { rs.writeHead(500, { 'Content-Type': 'application/json' }); rs.end(JSON.stringify({ error: { message: 'mock down' } })); return; }
      rs.writeHead(200, { 'Content-Type': 'application/json' });
      rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: MOCK_REPLY }] } }] }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockPort = mock.address().port;
  const mockBase = `http://127.0.0.1:${mockPort}/v1beta/models/gemini-2.0-flash:generateContent`;
  console.log('  mock Gemini on 127.0.0.1:' + mockPort);

  // ---- start the real server as a child, pointed at the mock ----
  const child = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: '3101',
      DATABASE_URL: process.env.DATABASE_URL || 'postgres://a4chand:a4chand-local@localhost:5432/a4chand',
      GEMINI_API_KEY: MOCK_KEY,
      GEMINI_API_BASE_URL: mockBase,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });
  const stop = async () => { try { child.kill('SIGTERM'); } catch (e) {} await sleep(500); mock.close(); };

  try {
    // wait for healthz
    let up = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await req('/api/healthz'); if (r.ok) { up = true; break; } } catch (e) {}
      await sleep(500);
    }
    check('server starts with mock Gemini env', up, serverLog.slice(-500));
    if (!up) { await stop(); console.log(`\n== ${pass} passed, ${fail} failed ==`); process.exit(1); }

    // admin login (local seed)
    let r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'a4chand', password: 'a4chand-admin' }) });
    check('admin login', r.ok && r.data.user.role === 'admin', JSON.stringify(r.data));
    const adminTok = r.data.token;

    // status: configured from ENV, key never in the body
    r = await req('/api/admin/ai/status', {}, adminTok);
    check('AI status: configured=true, source=env, key never returned',
      r.ok && r.data.configured === true && r.data.source === 'env' && r.data.model === 'gemini-2.0-flash'
      && !JSON.stringify(r.data).includes(MOCK_KEY), JSON.stringify(r.data));
    r = await req('/api/ai/status', {}, adminTok);
    check('public AI status: configured only, no key, no source detail leak',
      r.ok && r.data.configured === true && !('key' in r.data) && !JSON.stringify(r.data).includes(MOCK_KEY), JSON.stringify(r.data));

    // test endpoint hits the mock with the key (server-side only)
    const before = seen.length;
    r = await req('/api/admin/ai/test', { method: 'POST', body: '{}' }, adminTok);
    check('admin AI test -> ok, reply is the mocked text',
      r.ok && r.data.ok === true && r.data.reply === MOCK_REPLY, JSON.stringify(r.data));
    check('mock Gemini was called exactly once by the test',
      seen.length === before + 1, 'calls=' + seen.length);
    check('mock saw the key only in the server-side request URL (never in any API response)',
      seen.length > 0 && String(seen[seen.length - 1].url).includes('key=' + MOCK_KEY));

    // test user (idempotent: may already exist from a previous run)
    await req('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: 'aimock', password: 'aimock1234', displayName: 'AI Mock' }) });
    await req('/api/admin/users/aimock/approve', { method: 'POST', body: '{}' }, adminTok);
    r = await req('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'aimock', password: 'aimock1234' }) });
    check('aimock user approved + logs in', r.ok && !!r.data.token, JSON.stringify(r.data));
    const userTok = r.data.token;

    // plain text -> Gemini reply (not the built-in one)
    r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'Hello mock AI, write a birthday wish' }) }, userTok);
    check('message to A4CHAND AI sends', r.status === 201, JSON.stringify(r.data));
    await sleep(300);
    r = await req('/api/messages/a4chand-ai%7Caimock', {}, userTok);
    const aiMsg = (r.data.messages || []).filter((m) => m.from === 'a4chand-ai').pop();
    check('AI reply is the MOCKED Gemini reply (real AI path used)',
      !!aiMsg && aiMsg.text === MOCK_REPLY, JSON.stringify((r.data.messages || []).slice(-2).map((m) => m.text.slice(0, 60))));
    const lastCall = seen[seen.length - 1];
    const lastPrompt = JSON.stringify(lastCall.body || {});
    check('mock prompt contains the user text',
      lastPrompt.includes('Hello mock AI'), lastPrompt.slice(0, 300));
    check('mock prompt carries a system instruction (A4CHAND AI role)',
      lastPrompt.includes('A4CHAND AI'), lastPrompt.slice(0, 300));

    // Drive link -> prompt must carry the link as context
    r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'Edit this video https://drive.google.com/file/d/abc123/view please make a cut list' }) }, userTok);
    await sleep(300);
    const driveCall = seen[seen.length - 1];
    const drivePrompt = JSON.stringify(driveCall.body || {});
    check('Drive-link message: prompt sent to Gemini contains the Drive link',
      drivePrompt.includes('drive.google.com/file/d/abc123'), drivePrompt.slice(0, 500));
    check('Drive-link message: prompt says the AI cannot open the link (no false claim)',
      /cannot open/i.test(drivePrompt), drivePrompt.slice(0, 500));
    r = await req('/api/messages/a4chand-ai%7Caimock', {}, userTok);
    const aiDrive = (r.data.messages || []).filter((m) => m.from === 'a4chand-ai').pop();
    check('Drive-link message: AI still replies (mocked)', !!aiDrive && aiDrive.text === MOCK_REPLY);

    // image attachment -> prompt must carry attachment context (name + type)
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const fd = new FormData();
    fd.append('file', new Blob([PNG], { type: 'image/png' }), 'myclip.png');
    const upRes = await fetch(BASE + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + userTok }, body: fd });
    const upData = await upRes.json().catch(() => ({}));
    check('image upload for AI test', upRes.status === 200 && !!upData.url, JSON.stringify(upData));
    r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'image', mediaUrl: upData.url, text: 'my clip' }) }, userTok);
    await sleep(300);
    const imgCall = seen[seen.length - 1];
    const imgPrompt = JSON.stringify(imgCall.body || {});
    check('attachment message: prompt describes the image file (name + type)',
      /Attachment/i.test(imgPrompt) && /image/i.test(imgPrompt), imgPrompt.slice(0, 500));

    // key never leaks in any user-facing response
    r = await req('/api/messages/a4chand-ai%7Caimock', {}, userTok);
    check('message history never contains the key', !JSON.stringify(r.data).includes(MOCK_KEY));
    r = await req('/api/admin/settings', {}, adminTok);
    check('admin settings never contains the key', !JSON.stringify(r.data).includes(MOCK_KEY));
    const clientJs = await (await fetch(BASE + '/app.js')).text();
    check('client bundle has no Gemini endpoint / key env name / mock key',
      !clientJs.includes('generativelanguage') && !clientJs.includes('GEMINI_API_KEY') && !clientJs.includes(MOCK_KEY));

    // non-admin guards
    r = await req('/api/admin/ai/key', { method: 'POST', body: JSON.stringify({ geminiApiKey: 'x' }) }, userTok);
    check('non-admin cannot save AI key (403)', r.status === 403);
    r = await req('/api/admin/ai/test', { method: 'POST', body: '{}' }, userTok);
    check('non-admin cannot test AI key (403)', r.status === 403);

    // ---- Gemini down -> built-in fallback still replies ----
    mockUp = false;
    r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'Salam AI fallback check' }) }, userTok);
    await sleep(300);
    r = await req('/api/messages/a4chand-ai%7Caimock', {}, userTok);
    const fb = (r.data.messages || []).filter((m) => m.from === 'a4chand-ai').pop();
    check('Gemini down: AI falls back to built-in reply (no crash, no empty reply)',
      !!fb && /A4CHAND AI/.test(fb.text) && fb.text !== MOCK_REPLY, JSON.stringify(fb && fb.text.slice(0, 120)));
    mockUp = true;

    // ---- Gemini 403 SERVICE_DISABLED -> test endpoint surfaces reason + fix ----
    mockOverride = (rq, rs) => {
      rs.writeHead(403, { 'Content-Type': 'application/json' });
      rs.end(JSON.stringify({ error: { code: 403, message: 'Generative Language API has not been used in project 790603621035 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/generativelanguage.googleapis.com/overview?project=790603621035', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', domain: 'googleapis.com' }] } }));
      return true;
    };
    r = await req('/api/admin/ai/test', { method: 'POST', body: '{}' }, adminTok);
    check('Gemini 403 SERVICE_DISABLED: test returns 502 with reason + fix (not just a bare status)',
      r.status === 502 && r.data.ok === false && r.data.reason === 'SERVICE_DISABLED' && /Enable/i.test(r.data.fix || '') && /generativelanguage/.test(r.data.fix || ''), JSON.stringify(r.data));
    check('403 diagnosis never contains the key', !JSON.stringify(r.data).includes(MOCK_KEY));
    r = await req('/api/admin/ai/status', {}, adminTok);
    check('AI status carries lastError with the 403 reason',
      r.ok && r.data.lastError && r.data.lastError.reason === 'SERVICE_DISABLED' && r.data.lastError.status === 403, JSON.stringify(r.data));
    r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ to: 'a4chand-ai', type: 'text', text: 'Salam AI 403 check' }) }, userTok);
    await sleep(300);
    r = await req('/api/messages/a4chand-ai%7Caimock', {}, userTok);
    const fb403 = (r.data.messages || []).filter((m) => m.from === 'a4chand-ai').pop();
    check('Gemini 403: AI falls back to built-in reply (no crash)',
      !!fb403 && /A4CHAND AI/.test(fb403.text) && fb403.text !== MOCK_REPLY, JSON.stringify(fb403 && fb403.text.slice(0, 120)));
    mockOverride = null;

    // ---- 404 on gemini-2.0-flash -> retries gemini-1.5-flash once ----
    mockOverride = (rq, rs) => {
      if (String(rq.url).includes('gemini-1.5-flash')) {
        rs.writeHead(200, { 'Content-Type': 'application/json' });
        rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: MOCK_REPLY }] } }] }));
      } else {
        rs.writeHead(404, { 'Content-Type': 'application/json' });
        rs.end(JSON.stringify({ error: { code: 404, message: 'models/gemini-2.0-flash is not found for API version v1beta', status: 'NOT_FOUND' } }));
      }
      return true;
    };
    r = await req('/api/admin/ai/test', { method: 'POST', body: '{}' }, adminTok);
    check('Gemini 404 on gemini-2.0-flash: test succeeds via gemini-1.5-flash fallback',
      r.ok && r.data.ok === true && r.data.reply === MOCK_REPLY, JSON.stringify(r.data));
    mockOverride = null;
    r = await req('/api/admin/ai/status', {}, adminTok);
    check('after a successful call, lastError is cleared',
      r.ok && !r.data.lastError, JSON.stringify(r.data));
  } catch (e) {
    console.error('AI SMOKE CRASH:', e);
    fail++;
  }
  await stop();
  console.log(`\n== ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('AI SMOKE CRASH:', e); process.exit(2); });
