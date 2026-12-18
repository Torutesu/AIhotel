import test from 'node:test'
import assert from 'node:assert/strict'
import { reportLogon } from '../src/logon.mjs'
test('DGAP checks hotel before reporting and does not transmit Windows identifiers', async () => {
  const reports = []
  const api = {status:async()=>({hotelId:'a'}),post:async(path,body)=>reports.push({path,body})}
  await assert.rejects(reportLogon(api,'b','absent'))
  await assert.rejects(reportLogon(api,'a','user-name'))
  for (const state of ['absent','unknown','present']) await reportLogon(api,'a',state)
  assert.deepEqual(reports.map(r=>r.body.status),['ABORTED','ABORTED','SUCCEEDED'])
  assert.ok(reports.every(r=>r.path.endsWith('/runs') && r.body.hotelId==='a' && r.body.monitor==='DGAP_LOGON'))
})
