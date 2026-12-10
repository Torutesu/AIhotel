import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import {
  base32Decode,
  base32Encode,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  otpauthUri,
  totpCode,
  verifyTotp,
} from './totp.js'

// RFC 6238 付録 B のテストベクタ（SHA1、鍵は ASCII の "12345678901234567890"）
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'))

describe('TOTP（RFC 6238）', () => {
  it('RFC 6238 のテストベクタの下6桁と一致する', () => {
    expect(totpCode(RFC_SECRET, Math.floor(59 / 30))).toBe('287082')
    expect(totpCode(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804')
    expect(totpCode(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924')
    expect(totpCode(RFC_SECRET, Math.floor(2000000000 / 30))).toBe('279037')
  })

  it('base32 は往復できる', () => {
    const buf = Buffer.from('hello world, totp')
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true)
  })

  it('前後30秒は受け付け、それより外・使用済みの時間帯・形の違うコードは受け付けない', () => {
    const now = 1_700_000_000_000
    const step = Math.floor(now / 30_000)
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now)).toBe(step)
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), now)).toBe(step - 1)
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now)).toBe(step + 1)
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), now)).toBeNull()
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now, step)).toBeNull()
    expect(verifyTotp(RFC_SECRET, '12345', now)).toBeNull()
    expect(verifyTotp(RFC_SECRET, 'abcdef', now)).toBeNull()
  })

  it('otpauth の URI に発行者とアカウントが入る', () => {
    const uri = otpauthUri('ABC', 'user@example.com', 'レブスト')
    expect(uri.startsWith('otpauth://totp/')).toBe(true)
    expect(uri).toContain('secret=ABC')
    expect(decodeURIComponent(uri)).toContain('レブスト:user@example.com')
  })
})

describe('秘密鍵の暗号化と回復コード', () => {
  const key = Buffer.alloc(32, 7).toString('base64')

  it('暗号化したものは同じ鍵で戻せ、別の鍵では戻せない', () => {
    const stored = encryptSecret('SECRET', key)
    expect(stored).not.toContain('SECRET')
    expect(decryptSecret(stored, key)).toBe('SECRET')
    expect(() => decryptSecret(stored, Buffer.alloc(32, 8).toString('base64'))).toThrow()
  })

  it('回復コードは xxxx-xxxx が10個で重ならず、ハッシュは大文字・空白・ハイフンの有無を無視する', () => {
    const key = Buffer.alloc(32, 7).toString('base64')
    const codes = generateRecoveryCodes()
    expect(codes).toHaveLength(10)
    expect(new Set(codes).size).toBe(10)
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/)
    expect(hashRecoveryCode(` ${codes[0].toUpperCase()} `, key)).toBe(hashRecoveryCode(codes[0], key))
    expect(hashRecoveryCode(codes[0].replace('-', ''), key)).toBe(hashRecoveryCode(codes[0], key))
  })

  it('回復コードのハッシュは鍵つき（DB の写しだけでは総当たりで戻せない）', () => {
    const code = 'abcd-efgh'
    const a = hashRecoveryCode(code, Buffer.alloc(32, 7).toString('base64'))
    const b = hashRecoveryCode(code, Buffer.alloc(32, 8).toString('base64'))
    expect(a).not.toBe(b)
    expect(a).not.toBe(createHash('sha256').update('abcdefgh').digest('hex'))
  })
})
