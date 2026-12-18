// @ts-check
/** @param {ReturnType<typeof import('./api.mjs').createApi>} api
 * @param {string} hotelId @param {string} state */
export async function reportLogon(api, hotelId, state) {
  if (!['present', 'absent', 'unknown'].includes(state)) throw new Error('Invalid DGAP state')
  if ((await api.status()).hotelId !== hotelId) throw new Error('DGAP facility mismatch')
  const now = new Date().toISOString()
  return api.post('/api/v1/integrations/runs', {
    hotelId, monitor: 'DGAP_LOGON', startedAt: now, finishedAt: now,
    status: state === 'present' ? 'SUCCEEDED' : 'ABORTED',
    message: state === 'present' ? 'Windowsログオンを確認しました。' :
      state === 'absent' ? '取得時刻にWindowsが未ログオンです。再起動の有無を確認し、担当者がログオンしてDGAPの取得を再実行してください。' :
      'Windowsログオン状態を確認できません。DGAPの監視タスクを確認してください。',
  })
}
