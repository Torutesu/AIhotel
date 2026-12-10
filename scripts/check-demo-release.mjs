/** Read-only public release checks. Never reads or prints credentials/cookies. */
const targets = [
  { name: '配布用', origin: 'https://a-ihotel-frontend.vercel.app', admin: false, denied: 403 },
  { name: '運営用', origin: 'https://a-ihotel-frontend-z1j5.vercel.app', admin: true, denied: 401 },
]
let failures = 0
for (const target of targets) {
  try {
    const get = (path) => fetch(`${target.origin}${path}`, {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
    })
    const status = await get('/api/demo/status')
    if (status.status !== 200) throw new Error(`status HTTP ${status.status}`)
    const body = await status.json()
    if (body.success !== true || body.data?.shared !== true
      || body.data?.adminConsole !== target.admin || body.data?.adminConfigured !== true) {
      throw new Error('共有保存・運営権限・運営設定の状態が期待値と異なります')
    }
    const management = await get('/api/demo/trials')
    // Do not read the body: a permission regression must not expose trial records in logs.
    await management.body?.cancel()
    if (management.status !== target.denied) throw new Error(`匿名管理API HTTP ${management.status} (expected ${target.denied})`)
    console.log(`PASS ${target.name}: status=200 shared=true adminConsole=${target.admin} adminConfigured=true anonymousTrials=${management.status}`)
  } catch (error) {
    failures++
    console.error(`FAIL ${target.name}: ${error instanceof Error ? error.message : '確認失敗'}`)
  }
}
console.log('この検査はブラウザのログイン・再読込・画面操作の確認を代替しません。')
process.exitCode = failures ? 1 : 0
