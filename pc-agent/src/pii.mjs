// @ts-check
// 個人情報の列（連携規約 第3条・AI リスクシート No.2）。対応表がこれらの列を指していたら設定の誤りとして止める。
// 対応表に書いていない列は、そもそも読み出さない（変換後のデータに入らない）

const PII_PATTERNS = [
  /氏名|名前|姓名|お名前|宿泊者名|お客様名|利用者名|ゲスト名|顧客名|代表者|予約者|ﾌﾘｶﾞﾅ|フリガナ|ふりがな|カナ|ｶﾅ|かな|ローマ字/,
  // 英語の見出しは「客・利用者などを示す語 ＋ name」だけを止める。
  // Room Type Name・Plan Name・Company Name は個人情報ではないので、name 単独では止めない
  /\b(?:guest|customer|client|occupant|passenger|traveler|visitor|booker|representative|contact)\b.*\bname\b|\bname\b.*\b(?:guest|customer|client|occupant|passenger|traveler|visitor|booker|representative|contact)\b|\bfull\s*names?\b/i,
  /\b(?:first|last|given|family)\s*names?\b|\bsurname\b|\bkana\b/i,
  /住所|郵便|〒|所在地|\baddress\d*\b|\bpostal\b|\bpost\s*code\b|\bzip\s*(?:code)?\b/i,
  /電話|TEL|携帯|FAX|連絡先|\bphone(?:\s*(?:no\.?|number))?\d*\b|\bmobile(?:\s*(?:no\.?|number))?\d*\b|\bcontact\s*(?:no\.?|number)\b/i,
  /メール|e-?mail|mail/i,
  /カード|クレジット|クレカ|card/i,
  /会員番号|会員ID|会員ＩＤ|会員No|会員Ｎｏ|会員ナンバー|会員コード|マイレージ番号|\b(?:members?|membership|loyalty|rewards?|mileage|frequent\s*flyer)\s*(?:program\s*)?(?:id|no\.?|number|code)\b|\bff\s*(?:no\.?|number)\b|FF番号/i,
  /OTA.*(予約)?番号|サイト.*予約番号|予約サイト番号|外部予約番号/i,
  // 日本語でも OTA 名つきの番号だけを止め、PMS 内部の「予約番号」は送れるようにする
  /(?:楽天(?:トラベル)?|じゃらん|一休|るるぶ(?:トラベル)?|アゴダ|エクスペディア|yahoo!?トラベル|booking\.com|expedia|agoda|trip\.com|rakuten(?:\s+travel)?|jalan(?:\.net)?|yahoo!?(?:\s*travel)?|旅行会社|代理店).*(?:予約|確認).*(?:番号|ID|ＩＤ|No|Ｎｏ|ナンバー)|(?:予約|確認).*(?:番号|ID|ＩＤ|No|Ｎｏ|ナンバー).*(?:楽天(?:トラベル)?|じゃらん|一休|るるぶ(?:トラベル)?|アゴダ|エクスペディア|yahoo!?トラベル|booking\.com|expedia|agoda|trip\.com|rakuten(?:\s+travel)?|jalan(?:\.net)?|yahoo!?(?:\s*travel)?|旅行会社|代理店)/i,
  // 英語では PMS 内部番号（Reservation Number / Booking Number）まで止めないよう、OTA・外部・サイトの文脈があるものだけを止める
  /\b(?:ota|external|site|booking\s+site|travel\s+agency|booking\.com|expedia|agoda|rakuten|jalan(?:\.net)?|(?:ikyu|ikkyu)(?:\.com)?|trip\.com|tripcom|yahoo)\b.*\b(?:reservation|booking|confirmation)\s*(?:no\.?|number|id)?\b|\b(?:reservation|booking|confirmation)\s*(?:no\.?|number|id)?\b.*\b(?:ota|external|site|booking\s+site|travel\s+agency|booking\.com|expedia|agoda|rakuten|jalan(?:\.net)?|(?:ikyu|ikkyu)(?:\.com)?|trip\.com|tripcom|yahoo)\b/i,
  /備考|メモ|コメント|要望|特記|注意事項|連絡事項|申し送り|申送り|自由記述|自由記入|フリー記述|メッセージ|\bmemos?\b|\bcomments?\b|\bnotes?\b|\bremarks?\b|\brequests?\b|\binstructions?\b|\bmessages?\b|\bfree\s*(?:text|form|description|entry)\b/i,
  /生年月日|誕生日|性別|国籍|旅券|パスポート|\bdate\s*of\s*birth\b|\bbirth\s*date\b|\bbirthday\b|\bdob\b|\bgender\b|\bsex\b|\bnationality\b|\bpassport(?:\s*(?:no\.?|number))?\d*\b/i,
]

/** @param {string} header */
export function isPiiHeader(header) {
  // GuestName・dateOfBirth のような camelCase でも単語の切れ目を見られるようにする
  const normalized = header.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
  return PII_PATTERNS.some((p) => p.test(normalized))
}
