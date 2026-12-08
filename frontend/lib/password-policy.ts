// 新しいパスワードの検証（backend の passwordSchema と同じ方針。方針の中身は shared/validation）
import { z } from "zod"
import { PASSWORD_CHAR_RULES, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordCharMessage } from "@shared/validation"

export function newPasswordSchema(prefix = ""): z.ZodString {
  return PASSWORD_CHAR_RULES.reduce(
    (schema, rule) => schema.regex(rule.pattern, passwordCharMessage(rule.label)),
    z
      .string()
      .min(PASSWORD_MIN_LENGTH, `${prefix}${PASSWORD_MIN_LENGTH}文字以上で入力してください`)
      .max(PASSWORD_MAX_LENGTH, `${prefix}${PASSWORD_MAX_LENGTH}文字以内で入力してください`)
  )
}
