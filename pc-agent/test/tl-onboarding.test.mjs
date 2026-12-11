import test from 'node:test'
import assert from 'node:assert/strict'
import { onboarding } from '../src/tl-onboarding.mjs'

const screen = { origin:'https://www.tl-lincoln.net', view:'プラン・料金一覧', facilityName:'はいむるぶし', facilityId:'001', netGroup:'客室',
  observedAt:'2026-12-11T08:00:00Z', days:[{rows:[{plan:'朝食付',rank:'AS'}]}], password:'discard-me' }
test('確認用ファイルは必要項目のみ。通信は資格情報を含まないGETのみ', async () => {
  const result = await onboarding(screen, async (url, options) => {
    assert.equal(options?.credentials, 'omit')
    assert.equal(options?.redirect, 'manual')
    assert.equal(options?.body, undefined)
    assert.equal(new URL(String(url)).origin, 'https://staging.revenewstream.com')
    return String(url).endsWith('/trace') ? new Response('ip=192.0.2.1\n') : new Response('', {status:403})
  })
  assert.equal(result.sourceIp,'192.0.2.1')
  assert.equal(result.unauthenticatedStatus,403)
  assert.doesNotMatch(JSON.stringify(result),/discard-me|rank|password|days/)
  await assert.rejects(onboarding({...screen,facilityName:'他館'}))
  await assert.rejects(onboarding({...screen,days:[...screen.days,{rows:[{plan:'別'}]}]}))
})
