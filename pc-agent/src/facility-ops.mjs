import { createHash } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import { acquireLock } from './lock.mjs'

/**
 * @typedef {{externalCode:string,name:string,startDate:string,endDate:string,deadline?:string,participation?:string}} Promotion
 * @typedef {{facilityId:string,fetch:()=>Promise<{facilityId:string,complete:boolean,rows:Promotion[]}>}} Source
 * @param {Pick<ReturnType<typeof import('./api.mjs').createApi>,'post'|'status'>} api
 * @param {string} hotelId
 * @param {Map<string,Source>} sources
 * @param {string} dir
 * @param {boolean} [dryRun]
 */
export async function collectOta(api, hotelId, sources, dir, dryRun = true) {
  const release = await acquireLock(join(dir, 'ota.lock'))
  if (!release) throw Error('取得中')
  try {
    const status = await api.status()
    if (!hotelId || status.hotelId !== hotelId) throw Error('施設不一致')
    const channels = new Set([...(status.otaRefreshRequests ?? []), ...(status.otaScheduledChannels ?? [])])
    const results = new Map()
    for (const channel of channels) {
      if (typeof channel !== 'string') continue
      const source = sources.get(channel)
      if (!source?.facilityId.trim()) { results.set(channel,'UNCONFIGURED'); continue }
      let body
      try {
        const data = await source.fetch()
        if (data.facilityId !== source.facilityId || data.complete !== true || !Array.isArray(data.rows) ||
            new Set(data.rows.map(r => r.externalCode.trim())).size !== data.rows.length) throw Error()
        const rows = data.rows.map(({externalCode,name,startDate,endDate,deadline,participation}) =>
          ({channel,externalCode,name,startDate,endDate,deadline,participation}))
        body = { hotelId, rows, accounts:[{channel,status:'OK'}] }
      } catch {
        body = { hotelId, rows:[], accounts:[{channel,status:'FAILED'}] }
      }
      const path = '/api/v1/integrations/imports/ota-promotions'
      for (const trial of dryRun === false ? [true,false] : [true]) {
        const receipt = await api.post(path,{...body,dryRun:trial})
        if (receipt?.dryRun !== trial || receipt.total !== body.rows.length || receipt.accounts !== 1)
          throw Error('OTA受領内容不一致')
      }
      results.set(channel,body.accounts[0].status)
    }
    return results
  } finally { await release() }
}

/**
 * Trusted onsite adapter only. No command-line input is accepted as approval.
 * @typedef {{hotelId:string,facilityId:string,room:string,group:string,date:string,rank:string}} Cell
 * @typedef {Cell & {before:string,version:number,approvedAt:string}} Change
 * @param {Change} change
 * @param {{latest:()=>Promise<Change|null>,read:()=>Promise<Cell>,compareAndSet:(c:Change)=>Promise<void>}} adapter
 * @param {string} dir
 * @param {boolean} [execute]
 */
export async function applyApproved(change, adapter, dir, execute = false) {
  const c = Object.freeze({...change})
  const target = [c.hotelId,c.facilityId,c.room,c.group,c.date]
  if (target.some(x=>!x?.trim()) || !Number.isSafeInteger(c.version) || c.version < 1 ||
      !/^[A-Z]{1,2}$/.test(c.before) || !/^[A-Z]{1,2}$/.test(c.rank) || c.before === c.rank ||
      !(Date.parse(c.approvedAt) <= Date.now()) || !/^\d{4}-\d\d-\d\d$/.test(c.date) ||
      !Number.isFinite(Date.parse(c.date)) || new Date(c.date).toISOString().slice(0,10)!==c.date ||
      c.date < new Date(Date.now()+32400000).toISOString().slice(0,10)) return 'BLOCKED'
  /** @param {Cell} cell */
  const same = cell => cell.hotelId===c.hotelId && cell.facilityId===c.facilityId && cell.room===c.room &&
    cell.group===c.group && cell.date===c.date
  const current = await adapter.read()
  if (!same(current)) return 'BLOCKED'
  if (current.rank === c.rank) return 'MATCH'
  if (current.rank !== c.before) return 'CONFLICT'
  const latest = await adapter.latest()
  if (!latest || !same(latest) || latest.version!==c.version || latest.approvedAt!==c.approvedAt ||
      latest.before!==c.before || latest.rank!==c.rank) return 'BLOCKED'
  if (execute !== true) return 'PREVIEW'
  await mkdir(dir,{recursive:true})
  const id = createHash('sha256').update(JSON.stringify(target)).digest('hex')
  // A crash or lost acknowledgement must leave a durable stop for this cell across versions.
  const file = join(dir,id+'.pending')
  const handle = await open(file,'wx',0o600).catch(err=>{
    if (err.code !== 'EEXIST') throw err
    return null
  })
  if (!handle) return 'REVIEW'
  try { await handle.writeFile(JSON.stringify(c)); await handle.sync() } finally { await handle.close() }
  try {
    await adapter.compareAndSet(c)
    const after = await adapter.read()
    if (!same(after) || after.rank!==c.rank) return 'REVIEW'
    const { rename } = await import('node:fs/promises')
    await rename(file,join(dir,id+'.'+c.version+'.verified'))
    return 'VERIFIED'
  } catch { return 'REVIEW' }
}
