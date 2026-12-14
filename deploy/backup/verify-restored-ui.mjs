// Browser acceptance against an isolated restored database only. No secret logs.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/revest_qa_restore_[0-9_]+$/);
const require = createRequire('/opt/revest/package.json');
const { chromium, expect } = require('/opt/revest/node_modules/.pnpm/@playwright+test@1.64.1/node_modules/@playwright/test');
const { prisma } = await import('/opt/revest/backend/dist/lib/prisma.js');
const { hashPassword } = await import('/opt/revest/backend/dist/lib/auth.js');
const password = randomBytes(24).toString('base64url') + 'Aa1!';
const email = `qa-s3-browser-${randomBytes(8).toString('hex')}@example.invalid`;
let browser, user, stage = 'create_isolated_user';
try {
  user = await prisma.user.create({ data: { email, password: await hashPassword(password), name: 'Isolated S3 restore browser QA', role: 'PLATFORM_ADMIN' } });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  stage = 'render_login';
  await page.goto('http://127.0.0.1:3000');
  await expect(page.getByLabel('メールアドレス')).toBeVisible({ timeout: 30000 });
  stage = 'login_through_frontend';
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible({ timeout: 30000 });
  stage = 'reload_persistence';
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible({ timeout: 30000 });
  stage = 'frontend_database_health';
  const response = await page.request.get('http://127.0.0.1:3000/api/health');
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).success, true);
  console.log(JSON.stringify({ restoredBrowser: 'passed', checks: ['rendered_login', 'frontend_api_login', 'reload_persistence', 'frontend_database_health'] }));
} catch (error) {
  console.log(JSON.stringify({ restoredBrowser: 'failed', stage, errorType: error.name }));
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (user) await prisma.user.delete({ where: { id: user.id } });
  await prisma.$disconnect();
}
