export function rankApprovalKey(trialId: string, year: number, month: string | number): string {
  return `pricing:approved:${trialId}:${year}-${month}`
}
export function rankApprovalIndexKey(trialId: string): string {
  return `pricing:approved:index:${trialId}`
}
