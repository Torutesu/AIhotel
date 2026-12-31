export const staging = 'https://staging.revenewstream.com'
export const production = 'https://haimurubushi.revenewstream.com'

/** @param {unknown} value */
function confirmed(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim() &&
    !/REPLACE_|…|\.\.\.|[\r\n\t]/.test(value)
}

/** @param {Record<string,any>} c */
export function validTlTarget(c) {
  if (!c.tlScreen || c.datasets.length !== 1) return false
  if (c.apiBaseUrl === staging) return c.credential?.target !== 'revst-haimurubushi-tl-prod' &&
    c.expectedHotelId?.trim?.() !== 'prod-haimurubushi-v68075'
  const t = c.tlScreen, d = c.datasets[0]
  return c.apiBaseUrl === production && c.expectedHotelId === 'prod-haimurubushi-v68075' &&
    t.facilityName === 'はいむるぶし' && t.facilityId === 'V68075' &&
    confirmed(t.netGroup) && Array.isArray(t.plans) && t.plans.length === 1 && confirmed(t.plans[0]) &&
    d.rateGroupCode === 'ガーデンビュー・デラックス' && d.roomTypeCode === 'GVD' &&
    d.file === 'tl-rates.csv' && d.columns?.date === '宿泊日' && d.columns?.rankCode === '料金ランク' &&
    c.credential?.type === 'windows' && c.credential.target === 'revst-haimurubushi-tl-prod' &&
    c.workDir === './work-tl-prod' && c.stateDir === './state-tl-prod'
}
