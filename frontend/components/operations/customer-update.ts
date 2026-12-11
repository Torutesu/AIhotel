import type { OperationsCustomer } from "@/lib/operations-types";

type CustomerPayload = Partial<OperationsCustomer> & { activity?: string };

const fields = [
  "name",
  "hotelName",
  "email",
  "note",
  "contractStatus",
  "agencyId",
] as const;

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every((id) => b.includes(id));
}

/** 編集開始時の値と比べて変更された項目だけを送り、他担当者の保存を上書きしない。 */
export function customerUpdatePayload(
  editing: Partial<OperationsCustomer>,
  original: OperationsCustomer | null,
  activity: string,
  selectableTrialIds?: Set<string>,
): CustomerPayload {
  if (!editing.id) return { ...editing, activity };
  const payload: CustomerPayload = { activity };
  for (const key of fields) {
    if ((editing[key] ?? null) !== (original?.[key] ?? null)) {
      (payload as Record<string, unknown>)[key] = editing[key];
    }
  }
  const nextTrialIds = editing.trialIds ?? [];
  if (!sameIds(nextTrialIds, original?.trialIds ?? [])) {
    payload.trialIds = selectableTrialIds
      ? nextTrialIds.filter((id) => selectableTrialIds.has(id))
      : nextTrialIds;
  }
  return payload;
}
