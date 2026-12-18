// Empty database only. Do not copy staging users, keys, or captures.
const { createRequire } = require('node:module')
const { PrismaClient } = createRequire(process.cwd() + '/backend/package.json')('@prisma/client')
const fs = require('node:fs')
const db = new PrismaClient()
const tenantId = 'prod-haimurubushi'
const hotelId = 'prod-haimurubushi-v68075'
const name = 'はいむるぶし'
const group = 'ガーデンビュー・デラックス'
async function main() {
  const opts = JSON.parse(fs.readFileSync(0, 'utf8'))
  const target = new URL(process.env.DATABASE_URL)
  if (!['/revest_hm_prod', '/revest_launch_rehearsal'].includes(target.pathname) ||
      target.hostname !== '127.0.0.1' || !/^\$2[ab]\$12\$[.\/A-Za-z0-9]{53}$/.test(opts.passwordHash) ||
      !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(opts.email) || !Array.isArray(opts.ips) || opts.ips.length !== 3 || new Set(opts.ips).size !== 3 ||
      !opts.ips.every(ip => require('node:net').isIPv4(ip))) throw Error('Invalid launch settings')
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe('LOCK TABLE "Tenant", "Hotel", "User" IN EXCLUSIVE MODE')
    if (await tx.tenant.count() || await tx.hotel.count() || await tx.user.count()) throw Error('Database not empty')
    await tx.tenant.create({ data: { id: tenantId, code: tenantId, name, ipRestrictionEnabled: true, ipAllowlist: opts.ips.map(ip => ({ cidr: ip + '/32', label: '提供前の管理者確認' })) } })
    await tx.hotel.create({ data: { id: hotelId, tenantId, name, totalRooms: 156, scRateGroupCode: group } })
    await tx.hotelIntegration.createMany({ data: [
      { tenantId, hotelId, kind: 'SITE_CONTROLLER', product: 'TLリンカーン', status: 'PLANNED', note: 'V68075 / GVD 朝食付のみ。送信未開始。総客室数は仮登録。' },
      { tenantId, hotelId, kind: 'PMS', product: 'TAP', status: 'PLANNED' },
    ] })
    const user = await tx.user.create({ data: { tenantId, hotelId, email: opts.email, name: '導入管理者', role: 'ADMIN', password: opts.passwordHash, mustChangePassword: true } })
    await tx.auditLog.create({ data: { tenantId, action: 'CREATE', entity: 'Hotel', entityId: hotelId, newValue: { ownerId: user.id, provisionalRooms: true, integrations: 'PLANNED' } } })
  })
  console.log('Initialized isolated facility with first-login rotation')
}
main().catch(() => { console.error('Initialization refused or failed'); process.exitCode = 1 }).finally(() => db.$disconnect())
