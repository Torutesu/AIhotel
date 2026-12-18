/**
 * patch に現在値と違う項目が1つでもあるか。undefined は「変更しない」なので無視する。
 * Date は同じ瞬間なら変更なしとして扱う（フォームが同じ日付を新しい Date として返すため）
 */
export function hasChangedFields(current: object, patch: object): boolean {
  const currentValues = current as Record<string, unknown>
  return Object.entries(patch).some(([key, next]) => {
    if (next === undefined) return false
    const before = currentValues[key]
    if (before instanceof Date && next instanceof Date) return before.getTime() !== next.getTime()
    return before !== next
  })
}
