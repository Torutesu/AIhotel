import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

// 多要素認証（TOTP — RFC 6238。クラウドチェック 21-3・23-2）。認証アプリ（Google Authenticator・Microsoft Authenticator 等）と同じ
// 30秒・6桁・HMAC-SHA1。ライブラリに頼らず Node の crypto だけで作る（依存を増やさない）。

export const TOTP_PERIOD_SECONDS = 30
export const TOTP_DIGITS = 6
/** 端末の時計のずれを見込んで、前後1つ（±30秒）まで受け付ける */
export const TOTP_WINDOW = 1

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Encode(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch)
    if (idx < 0) throw new Error('base32 ではない文字が含まれています')
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/** 新しい秘密鍵（160ビット。base32） */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

export function totpStep(now: number = Date.now()): number {
  return Math.floor(now / 1000 / TOTP_PERIOD_SECONDS)
}

/** ある時間帯（step）の6桁のコード */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const binary = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS
  return binary.toString().padStart(TOTP_DIGITS, '0')
}

/**
 * コードを確かめる。合っていれば、その時間帯（step）を返す（使い回しを防ぐため、呼び出し側が最後に使った step より大きいことを確かめる）。
 * 合わなければ null
 */
export function verifyTotp(secret: string, code: string, now: number = Date.now(), lastUsedStep: number | null = null): number | null {
  const normalized = code.replace(/\s/g, '')
  if (!/^\d{6}$/.test(normalized)) return null
  const current = totpStep(now)
  for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta++) {
    const step = current + delta
    if (lastUsedStep != null && step <= lastUsedStep) continue
    const expected = Buffer.from(totpCode(secret, step))
    if (timingSafeEqual(expected, Buffer.from(normalized))) return step
  }
  return null
}

/** 認証アプリに読ませる URI（QR コードにする） */
export function otpauthUri(secret: string, account: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`)
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_PERIOD_SECONDS) })
  return `otpauth://totp/${label}?${params.toString()}`
}

// ---- 秘密鍵の暗号化（AES-256-GCM）。形式は v1:<iv>:<tag>:<暗号文>（いずれも base64） ----

export function encryptSecret(plain: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':')
}

export function decryptSecret(stored: string, keyBase64: string): string {
  const [version, iv, tag, data] = stored.split(':')
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('暗号化した秘密鍵の形式が違います')
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), Buffer.from(iv, 'base64'))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')
}

// ---- 回復コード（端末をなくしたとき用）。xxxx-xxxx（小文字の英数。紛らわしい文字を除く）を10個。DB には鍵つきハッシュだけ ----

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
export const RECOVERY_CODE_COUNT = 10

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    // 剰余の偏りを避けるため randomInt で1文字ずつ選ぶ
    const chars = Array.from({ length: 8 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)])
    return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`
  })
}

/** 大文字・空白・ハイフンの有無は問わない（「abcd-efgh」も「ABCDEFGH」も同じ） */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, '')
}

/**
 * 回復コードのハッシュ。コードは約39ビットしかないので、素の SHA-256 では DB の写しから総当たりで戻せる。
 * MFA_ENCRYPTION_KEY を鍵にした HMAC にして、DB だけでは戻せないようにする
 */
export function hashRecoveryCode(code: string, keyBase64: string): string {
  return createHmac('sha256', Buffer.from(keyBase64, 'base64'))
    .update(`recovery-code:${normalizeRecoveryCode(code)}`)
    .digest('hex')
}
