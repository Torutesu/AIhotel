// 推奨理由（#24 E4）。「なぜこのランクを推奨したか」を返す JSON で、
// モデルが変わっても形を変えない外部契約 v1 として固定する。
// 新しい要因を足すときは factors / adjustments の key を増やすだけにし、既存のキーの意味を変えない。

import type { GuardrailKey } from './strategyWeighting.js'

export const RATIONALE_VERSION = 1

export type RationaleFactorKey = 'occupancy' | 'adr' | 'competitor'

export interface RationaleFactor {
  key: RationaleFactorKey
  /** その観点だけで決めた場合のランク */
  rank: number
  /** 実際に効いた重み（%。データが無い観点を除いて按分した後） */
  weight: number
  /** その観点の入力値（観点ごとに中身が違う） */
  input: Record<string, number | string | null>
}

export interface RationaleV1 {
  version: typeof RATIONALE_VERSION
  modelVersion: string
  recommendedRank: number | null
  factors: RationaleFactor[]
  /**
   * 予測稼働率への補正（稼働率観点の内訳）。
   * pace = 前年同曜日と比べた予約の入り方（D-11）、otbFloor = 予約済みの室数を下限にした引き上げ（D-11）、
   * pattern = 背景と入り方が近い過去の日（近傍）の着地を混ぜた分（D-13）、
   * market = 外部要因エージェントが集めた市場の動き（インバウンド・アクセスなど。±6pt まで — D-13）、
   * coldStart = 実績の少ないホテルで、固定の 60% の代わりにホテルタイプの典型から決めた基準（impact は 60% との差 — D-13）。
   * input はその補正の材料（キーごとに中身が違う。無いこともある）
   */
  adjustments: Array<{
    key: 'event' | 'weekend' | 'pace' | 'otbFloor' | 'pattern' | 'coldStart' | 'market'
    impact: number
    input?: Record<string, number | string | null>
  }>
  /** 合成から外した観点と理由。no_data = データ無し、stale = 古い、zero_weight = 重み0 */
  excluded: Array<{ key: RationaleFactorKey; reason: 'no_data' | 'stale' | 'zero_weight' }>
  /** かかったガードレール（#17）。from → to の順にかかった */
  guardrails: Array<{ key: GuardrailKey; from: number; to: number }>
  /**
   * 日のタイプ（日のモデル — 2026-10）と、それに合わせて寄せた重み。型を作れないホテル・この項目を足す前の推奨では無い。
   * model = 稼働優先（occupancy）・バランス（balanced）・単価優先（adr）
   */
  dayType?: { name: string | null; model: 'occupancy' | 'balanced' | 'adr' | null }
  /**
   * 月の予算への向き合い方（D-13）。onTrack = 届いている、chase = 追う（優先モデルを1段稼働寄りにした）、
   * giveUp = 月初まで30日を切って届かない（予算は追わず売上の最大化）。gap = 予算 − 着地見込み。3か月より先の月・予算の無い月は無い
   */
  budget?: { stance: 'onTrack' | 'chase' | 'giveUp'; gap: number }
}
