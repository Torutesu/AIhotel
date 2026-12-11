// Standalone Playwright run: no trace, screenshots, response bodies or credentials in logs.
// Only the disposable account created by prepare-cross-host.py is accepted.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire('/opt/revest/e2e/package.json');
const { chromium, expect } = require('/opt/revest/node_modules/.pnpm/@playwright+test@1.64.1/node_modules/@playwright/test');
const { totpCode, totpStep } = await import('/opt/revest/backend/dist/lib/totp.js');
const user = JSON.parse(readFileSync('/mnt/qa-backup/var/tmp/revest-cross-host-qa-20261211/qa-user.json', 'utf8'));
assert.match(user.email, /^qa-public-mfa-[a-f0-9]+@example\.invalid$/);
assert.equal(user.url, 'https://staging.revenewstream.com');
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
const page = await context.newPage();
page.setDefaultTimeout(30000);
const checks = [];
const authResponses = [];
page.on('response', response => {
  const path = new URL(response.url()).pathname;
  if (path.startsWith('/api/v1/auth/')) authResponses.push({ path, status: response.status() });
});
let stage = 'public_login';
async function passwordLogin() {
  await page.getByLabel('メールアドレス').fill(user.email);
  await page.getByLabel('パスワード', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}
async function logout() {
  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
}
async function settings() {
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.getByRole('button', { name: 'アカウント', exact: true }).click();
}
try {
  await page.goto(user.url);
  await passwordLogin();
  await expect(page.getByRole('main')).toBeVisible();
  checks.push(stage);
  stage = 'public_mfa_setup';
  await settings();
  await page.getByRole('button', { name: '設定を始める', exact: true }).click();
  await expect(page.getByAltText('認証アプリに読ませる QR コード')).toBeVisible();
  const secret = (await page.getByLabel('セットアップキー').innerText()).replace(/\s/g, '');
  await page.getByLabel('2. アプリに表示された6桁のコード').fill(totpCode(secret, totpStep()));
  await page.getByRole('button', { name: '有効にする', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('listitem')).toHaveCount(10);
  const codes = await dialog.getByRole('listitem').allTextContents();
  await dialog.getByRole('button', { name: '控えました' }).click();
  await expect(page.getByText('回復コードの残り 10 個')).toBeVisible();
  checks.push(stage);
  await logout();
  stage = 'public_mfa_challenge';
  await passwordLogin();
  await expect(page.getByLabel('確認コード', { exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toBeHidden();
  checks.push(stage);
  stage = 'public_totp_login';
  await new Promise(resolve => setTimeout(resolve, 31000 - (Date.now() % 30000)));
  await page.getByLabel('確認コード', { exact: true }).fill(totpCode(secret, totpStep()));
  await page.getByRole('button', { name: '確認してログイン' }).click();
  await expect(page.getByRole('main')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
  checks.push(stage, 'public_totp_reload_persistence');
  await logout();
  stage = 'public_recovery_login';
  await passwordLogin();
  await page.getByLabel('確認コード', { exact: true }).fill(codes[0]);
  await page.getByRole('button', { name: '確認してログイン' }).click();
  await expect(page.getByRole('main')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
  checks.push(stage, 'public_recovery_reload_persistence');
  await logout();
  stage = 'public_recovery_replay_rejected';
  await passwordLogin();
  await page.getByLabel('確認コード', { exact: true }).fill(codes[0]);
  const denied = page.waitForResponse(r => r.url().endsWith('/api/v1/auth/login') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '確認してログイン' }).click();
  assert.equal((await denied).status(), 401);
  await expect(page.getByRole('main')).toBeHidden();
  checks.push(stage);
  stage = 'public_second_recovery_and_disable';
  await page.getByLabel('確認コード', { exact: true }).fill(codes[1]);
  await page.getByRole('button', { name: '確認してログイン' }).click();
  await expect(page.getByRole('main')).toBeVisible();
  await settings();
  await expect(page.getByText('回復コードの残り 8 個')).toBeVisible();
  await page.getByRole('button', { name: '無効にする', exact: true }).click();
  await dialog.getByLabel('パスワード', { exact: true }).fill(user.password);
  await dialog.getByLabel('確認コードか回復コード').fill(codes[2]);
  await dialog.getByRole('button', { name: '無効にする', exact: true }).click();
  await expect(page.getByRole('button', { name: '設定を始める', exact: true })).toBeVisible();
  checks.push(stage);
  await logout();
  console.log(JSON.stringify({ publicMfa: 'passed', origin: user.url, checks, authResponses }));
} catch (error) {
  console.log(JSON.stringify({ publicMfa: 'failed', stage, errorName: error.name, completed: checks, authResponses }));
  process.exitCode = 1;
} finally {
  await context.close();
  await browser.close();
}
