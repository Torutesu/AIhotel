// A checksum binds the inspected rows to the local mapping. It is not a signature.
// No facility names or plan names leave the PC in the CSV.
/** @typedef {Record<string,any>} Settings */
import { createHash } from 'node:crypto'

/** @param {Settings} config @param {string} time @param {string[]} lines */
export function observationId(config, time, lines) {
  const ds = config.datasets[0], scope = config.tlScreen
  if (!scope || !Array.isArray(scope.plans) || config.datasets.length !== 1) throw Error('TLの照合設定が必要です')
  return createHash('sha256').update(JSON.stringify([
    'TL-v1', config.apiBaseUrl, config.expectedHotelId, scope.facilityId, scope.facilityName,
    scope.netGroup, [...scope.plans].sort(), ds.rateGroupCode, ds.roomTypeCode, time, lines,
  ])).digest('hex')
}

/** @param {Settings} config @param {string} time @param {string[]} lines */
export function observationCsv(config, time, lines) {
  const id = observationId(config, time, lines)
  return ['宿泊日,料金ランク,取得日時,照合ID', ...lines.map(line => [line, time, id].join(',')), ''].join('\r\n')
}

/** @param {Settings} config @param {string} text @param {Record<string,unknown>[]} rows @param {Date} now */
export function checkObservation(config, text, rows, now) {
  const time = text.split('\n', 2)[1]?.split(',')[2]
  const age = now.getTime() - Date.parse(time)
  const lines = rows.map(r => [r.date, r.rankCode].join(','))
  if (!Number.isFinite(age) || age < 0 || age > config.maxSourceAgeHours * 3600000 ||
      text !== observationCsv(config, time, lines)) throw Error('取得時刻・施設・プラン・料金データの照合に失敗しました。元の画面記録を確認してください')
  return { capturedAt: time, runId: observationId(config, time, lines) }
}
