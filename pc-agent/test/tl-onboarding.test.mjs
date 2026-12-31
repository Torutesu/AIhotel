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

import { validateConfig } from '../src/config.mjs'
import { readFileSync } from 'node:fs'
test('本番の到達確認では指定施設の匿名GETだけを許可',async()=>{
  const calls = /** @type {string[]} */ ([])
  /** @type {typeof fetch} */
  const probe = async (url,opts={}) => {
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'manual')
    assert.equal(opts.body,undefined)
    calls.push(String(url))
    return new Response('',{status:401})
  }
  const hm = {...screen,facilityId:'V68075'}
  await assert.rejects(onboarding(screen,probe,'production'))
  await assert.rejects(onboarding(hm,probe,'invalid'))
  const r = await onboarding(hm,probe,'production')
  assert.equal(r.unauthenticatedStatus,401)
  assert.deepEqual(calls,['https://haimurubushi.revenewstream.com/cdn-cgi/trace','https://haimurubushi.revenewstream.com/api/v1/integrations/status'])
})
test('本番で検証用設定・別施設・不明プラン・共有フォルダを拒否',()=>{
  const c=JSON.parse(readFileSync(new URL('../config.tl.example.json',import.meta.url),'utf8'))
  const check=()=>validateConfig(c,'config.json')
  c.apiBaseUrl='https://haimurubushi.revenewstream.com'
  assert.throws(check)
  Object.assign(c,{expectedHotelId:'prod-haimurubushi-v68075',workDir:'./work-tl-prod',stateDir:'./state-tl-prod'})
  c.credential.target='revst-haimurubushi-tl-prod'
  Object.assign(c.tlScreen,{facilityId:'V68075',netGroup:'検証用',plans:['照合テスト']})
  Object.assign(c.datasets[0],{rateGroupCode:'ガーデンビュー・デラックス',roomTypeCode:'GVD'})
  check()
  for(const [obj,key,value] of [[c,'apiBaseUrl','https://staging.revenewstream.com'],[c,'expectedHotelId','other'],[c.tlScreen,'facilityId','other'],[c.tlScreen,'plans',['REPLACE_PLAN']],[c,'workDir','./work-tl'],[c.credential,'target','revst-haimurubushi-tl'],[c.datasets[0],'roomTypeCode','']]){
    const old=obj[key];obj[key]=value;assert.throws(check);obj[key]=old
  }
})
