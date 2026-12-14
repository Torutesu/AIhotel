// Run only against the disposable restored database, never the source database.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
let stage = 'load';
process.on('uncaughtException', error => {
  const invalidConfigFields = error.message.startsWith('環境変数の検証に失敗しました:')
    ? error.message.split('\n').slice(1).map(line => line.trim().split(':')[0]) : [];
  process.stdout.write(JSON.stringify({ failedStage: stage, errorName: error.name, errorCode: error.code ?? null, invalidConfigFields }) + '\n');
  process.exit(1);
});
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/revest_qa_restore_[0-9_]+$/);
const { prisma } = await import('/opt/revest/backend/dist/lib/prisma.js');
const { hashPassword } = await import('/opt/revest/backend/dist/lib/auth.js');
const { totpCode, totpStep } = await import('/opt/revest/backend/dist/lib/totp.js');
const { app } = await import('/opt/revest/backend/dist/app.js');
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1/auth`;
const password = randomBytes(24).toString('base64url') + 'Aa1!';
const email = `qa-${randomBytes(8).toString('hex')}@example.invalid`;
const checks = [];
async function request(path, data, token, expected = 200) {
  stage = path;
  const res = await fetch(base + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  assert.equal(res.status, expected, `${path}: expected ${expected}, received ${res.status}`);
  return (await res.json()).data;
}
try {
  stage = 'create_isolated_user';
  await prisma.user.create({ data: { email, password: await hashPassword(password), name: 'Isolated restore QA', role: 'PLATFORM_ADMIN' } });
  const first = await request('/login', { email, password });
  const token = first.tokens.accessToken;
  checks.push('restored_database_login');
  const setup = await request('/mfa/setup', {}, token);
  const enabled = await request('/mfa/enable', { code: totpCode(setup.secret, totpStep()) }, token);
  assert.equal(enabled.recoveryCodes.length, 10);
  checks.push('mfa_setup_enable');
  await request('/login', { email, password }, undefined, 401);
  checks.push('password_alone_rejected');
  // Wait for a genuinely new time step; enabling consumes the current code.
  await new Promise(resolve => setTimeout(resolve, 31000 - (Date.now() % 30000)));
  const code = totpCode(setup.secret, totpStep());
  const second = await request('/login', { email, password, mfaCode: code });
  assert.ok(second.tokens.accessToken);
  checks.push('totp_login');
  await request('/login', { email, password, mfaCode: code }, undefined, 401);
  checks.push('totp_replay_rejected');
  const recovery = await request('/login', { email, password, mfaCode: enabled.recoveryCodes[0] });
  checks.push('recovery_login');
  await request('/login', { email, password, mfaCode: enabled.recoveryCodes[0] }, undefined, 401);
  checks.push('recovery_replay_rejected');
  const status = await request('/mfa', undefined, recovery.tokens.accessToken);
  assert.equal(status.recoveryCodesRemaining, 9);
  const refreshed = await request('/refresh', { refreshToken: recovery.tokens.refreshToken });
  const me = await request('/me', undefined, refreshed.tokens.accessToken);
  assert.equal(me.email, email);
  checks.push('refresh_and_authenticated_read');
  process.stdout.write(JSON.stringify({ passed: checks }) + '\n');
} finally {
  server.close();
  await prisma.$disconnect();
}
