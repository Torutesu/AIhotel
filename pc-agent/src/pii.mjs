// @ts-check
// 個人情報の列（連携規約 第3条・AI リスクシート No.2）。対応表がこれらの列を指していたら設定の誤りとして止める。
// 対応表に書いていない列は、そもそも読み出さない（変換後のデータに入らない）

const PII_PATTERNS = [
  /氏名|名前|姓名|お名前|宿泊者名|お客様名|利用者名|ゲスト名|代表者|予約者|ﾌﾘｶﾞﾅ|フリガナ|カナ|ｶﾅ|ローマ字/,
  /住所|郵便|〒|所在地/,
  /電話|TEL|携帯|FAX/i,
  /メール|e-?mail|mail/i,
  /カード|クレジット|card/i,
  /会員番号|会員ID|会員ＩＤ|会員No|会員Ｎｏ|会員ナンバー/i,
  /OTA.*(予約)?番号|サイト.*予約番号|予約サイト番号|外部予約番号/i,
  /備考|メモ|コメント|要望|note|remark/i,
  /生年月日|誕生日|性別|国籍|旅券|パスポート/,
]

/** @param {string} header */
export function isPiiHeader(header) {
  return PII_PATTERNS.some((p) => p.test(header))
}
