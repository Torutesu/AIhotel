// zod のオブジェクト全体のチェックの共通設定（backend の validators.ts と frontend のフォームで同じものを使う）。
// zod には依存しない（型は最小限の形で受ける）。backend は dist（shared の build）を実行時に読み込む。

/** 全体のチェックが出したエラーの目印（項目のエラーと見分けるため） */
const OBJECT_CHECK_PARAMS = { objectCheck: true } as const

/**
 * オブジェクト全体の追加チェック（期間の前後・合計100%・料金の大小・確認用パスワードの一致など）を、
 * 中の項目がすべて合格したときだけ動かす。
 * zod 4 は中の項目が不合格でも追加チェックを動かすため、日付に変換される前の文字列が渡って例外（500）になったり、
 * 項目のエラーと全体のエラーが重なって出たりする。zod 3 と同じく、項目のエラーがあるときは項目のエラーだけを返す。
 * ほかの全体のチェックのエラー（params の目印つき）は項目のエラーに数えないので、全体のチェックは前のものが
 * 不合格でもすべて動き、エラーをまとめて返す（zod 3 と同じ）。
 *
 * - refine: `{ ...ifFieldsValid, message }` を渡す
 * - superRefine: `{ when: ifFieldsValid.when }` を渡し、addIssue に `params: ifFieldsValid.params` を付ける
 */
export const ifFieldsValid = {
  params: OBJECT_CHECK_PARAMS,
  when: (payload: { issues: readonly unknown[] }): boolean =>
    payload.issues.every((issue) => (issue as { params?: Record<string, unknown> }).params?.objectCheck === true),
}

/**
 * 全国地方公共団体コードの検査数字（第6桁）。
 * 総務省の方式: 第1〜5桁に 6・5・4・3・2 を乗じた積の和を11で割り、
 * 「11 − 余り」の下1桁を検査数字とする
 */
export function hasValidMunicipalityCheckDigit(value: string): boolean {
  if (!/^\d{6}$/.test(value)) return false
  const weights = [6, 5, 4, 3, 2]
  const sum = weights.reduce((total, weight, index) => total + Number(value[index]) * weight, 0)
  return (11 - (sum % 11)) % 10 === Number(value[5])
}

/**
 * 料金ランクの段階数の上限（F-SET-02）。ホテルごとに必要な段階だけ登録する。
 * 以前は40段階に統一していたが、はいむるぶし（80段階）・HG の料金表（71段階）に合わせて100に上げた（2026-12-08）
 */
export const MAX_PRICE_RANKS = 100

/**
 * パスワードの方針（登録・変更・招待・初期パスワードで共通。backend の passwordSchema と画面のフォームが使う）。
 *
 * クラウドサービスのチェックシート（22-5）の回答「英数記号8文字以上・5回の失敗でロック・3か月ごとに更新」に合わせる。
 * - 長さ: 審査基準の「10桁以上・英数混合を推奨」に合わせて10文字以上（回答の8文字より厳しい側 — #142）
 * - 文字の種類: 英大文字・英小文字・数字・記号をそれぞれ1文字以上（PASSWORD_CHAR_RULES）
 * - 有効期限: 最後に変えてから PASSWORD_MAX_AGE_DAYS 日。過ぎたら次のリクエストから変更を求める（backend）
 * - 履歴: 直近 PASSWORD_HISTORY_GENERATIONS 世代（今のパスワードを含む）と同じものは使えない（backend）
 * - ロック: 5回続けて失敗したら15分（backend の authService）
 */
export const PASSWORD_MIN_LENGTH = 10
export const PASSWORD_MAX_LENGTH = 128
/** パスワードの有効期限（日）。3か月ごとの更新（チェックシート 22-5）を90日とする */
export const PASSWORD_MAX_AGE_DAYS = 90
/** 再利用を禁じる世代数（今のパスワードを含む）。3なら今と直前2回のパスワードに戻せない */
export const PASSWORD_HISTORY_GENERATIONS = 3

/** パスワードに必ず含める文字の種類。記号は ASCII の記号（!"#$%&'()*+,-./:;<=>?@[\]^_`{|}~） */
export const PASSWORD_CHAR_RULES: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /[A-Z]/, label: '英大文字' },
  { pattern: /[a-z]/, label: '英小文字' },
  { pattern: /[0-9]/, label: '数字' },
  { pattern: /[!-/:-@[-`{-~]/, label: '記号' },
]

/** 画面に出すパスワードの条件 */
export const PASSWORD_RULE_TEXT = `${PASSWORD_MIN_LENGTH}文字以上で、${PASSWORD_CHAR_RULES.map((r) => r.label).join('・')}をそれぞれ1文字以上含めてください`

/** 足りない文字の種類のエラー文（例「記号を含めてください」） */
export function passwordCharMessage(label: string): string {
  return `${label}を含めてください`
}
