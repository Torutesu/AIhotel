import { describe, expect, it } from 'vitest'
import { commitImport, rejectRows, type ImportHotel } from './importKit.js'

const hotel: ImportHotel = { id: 'hotel-1', tenantId: 'tenant-1', totalRooms: 100, compCountsAsSold: false }

describe('commitImport（D-13 取り込み共通部品）', () => {
  it('行が期間を持つ取り込みでは、summary の終了日を endDates から出す', async () => {
    const result = await commitImport({
      hotel,
      dryRun: true,
      dates: ['2026-12-03', '2026-12-01'],
      endDates: ['2026-12-10', '2026-12-02'],
      existing: 1,
      write: async () => {
        throw new Error('dryRun では書かない')
      },
    })

    expect(result).toMatchObject({
      dryRun: true,
      total: 2,
      created: 1,
      updated: 1,
      startDate: '2026-12-01',
      endDate: '2026-12-10',
      tenantId: 'tenant-1',
    })
  })

  it('endDates が無ければ従来どおり dates の最後を終了日にする', async () => {
    const result = await commitImport({
      hotel,
      dryRun: true,
      dates: ['2026-12-03', '2026-12-01'],
      existing: 0,
      write: async () => {},
    })

    expect(result.startDate).toBe('2026-12-01')
    expect(result.endDate).toBe('2026-12-03')
  })
})

describe('rejectRows（D-13 取り込み共通部品）', () => {
  it('取り込みごとの全件失敗メッセージを保ちながら 400 にする', () => {
    try {
      rejectRows([{ field: '基本情報!2', message: '総客室数は1以上の整数で入力してください' }], '取り込めない箇所があります。何も取り込んでいません')
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({
        statusCode: 400,
        message: '取り込めない箇所があります。何も取り込んでいません',
        errors: [{ field: '基本情報!2', message: '総客室数は1以上の整数で入力してください' }],
      })
    }
  })
})
