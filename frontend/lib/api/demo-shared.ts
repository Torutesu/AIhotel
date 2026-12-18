// デモのトライアルの共有保存（app/api/demo/）を呼ぶ。デモモードでだけ使う。
//
// 共有保存（Upstash Redis）が設定されていれば、運営用 URL で発行したトライアルの ID が
// 配布用 URL や他の人の端末でも使える。未設定ならブラウザ内の保存（demo-admin.ts）に戻る。

import type { ApproveRanksRequest, CreateTrialRequest, RankApprovalState, TrialCredentials, TrialLoginInfo, TrialSummary, UpdateTrialRequest } from "@shared/types"
import type { AgencyAccount, OperationsCustomer, OperationsIdentity } from "@/lib/operations-types"
import { ApiClientError, AUTH_EXPIRED_EVENT, clearTokens } from "./client"

export interface DemoSharedStatus {
  shared: boolean
  adminConsole: boolean
  adminConfigured: boolean
}

type Envelope<T> = { success: true; data: T } | { success: false; error: string }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...init.headers },
    })
  } catch {
    throw new ApiClientError(0, "サーバーに接続できません。通信環境を確認してもう一度お試しください")
  }
  const body = (await res.json().catch(() => null)) as Envelope<T> | null
  if (!res.ok || !body || !body.success) {
    if (res.status === 401 && path !== "/api/demo/admin/session" && path !== "/api/demo/trial-session") {
      clearTokens()
      if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
    }
    throw new ApiClientError(res.status, body && !body.success ? body.error : "処理に失敗しました")
  }
  return body.data
}

let statusPromise: Promise<DemoSharedStatus> | null = null

/** 設定状態を取得。通信失敗を「共有保存なし」と取り違えない。 */
export function demoSharedStatus(): Promise<DemoSharedStatus> {
  statusPromise ??= call<DemoSharedStatus>("/api/demo/status").catch((error) => {
    statusPromise = null
    throw error
  })
  return statusPromise
}

/** テスト用 */
export function resetDemoSharedStatus() {
  statusPromise = null
}

export interface OperatorSummary { email: string; active: boolean; configured: boolean; self: boolean; primary: boolean }
export interface OperationsSession { loggedIn: boolean; email?: string; identity?: OperationsIdentity }
type CustomerInput = Partial<OperationsCustomer> & { activity?: string }
export const demoShared = {
  rankApprovals(hotelId: string, year: number, month: number): Promise<RankApprovalState> {
    return call(`/api/demo/rank-approvals?hotelId=${encodeURIComponent(hotelId)}&year=${year}&month=${month}`)
  },
  approveRanks(input: ApproveRanksRequest): Promise<RankApprovalState> {
    return call("/api/demo/rank-approvals", { method: "POST", body: JSON.stringify(input) })
  },
  operators(): Promise<OperatorSummary[]> { return call("/api/demo/admin/operators") },
  manageOperator(email: string, action: "invite" | "reset" | "disable" | "enable"): Promise<{ email: string; expiresAt: string | null; url: string | null }> {
    return call("/api/demo/admin/operators", { method: "POST", body: JSON.stringify({ email, action }) })
  },
  trialLinkLogin(trialId: string, accessToken: string): Promise<{ email: string; name: string; expiresAt: string }> {
    return call("/api/demo/trial-session", { method: "POST", body: JSON.stringify({ trialId, accessToken }) })
  },
  activateOperator(input: { id: string; token: string; password: string }): Promise<{ email: string }> {
    return call("/api/demo/admin/activate", { method: "POST", body: JSON.stringify(input) })
  },
  adminSession(): Promise<OperationsSession> {
    return call("/api/demo/admin/session")
  },
  adminLogin(email: string, password: string): Promise<OperationsSession> {
    return call("/api/demo/admin/session", { method: "POST", body: JSON.stringify({ email, password }) })
  },
  async adminLogout(): Promise<void> {
    await call("/api/demo/admin/session", { method: "DELETE" })
  },
  agencies(): Promise<AgencyAccount[]> {
    return call("/api/demo/operations/agencies")
  },
  createAgency(input: { name: string; email: string }): Promise<{ account: AgencyAccount; password: string }> {
    return call("/api/demo/operations/agencies", { method: "POST", body: JSON.stringify(input) })
  },
  updateAgency(id: string, input: { active?: boolean; resetPassword?: boolean; name?: string }): Promise<{ account: AgencyAccount; password?: string }> {
    return call(`/api/demo/operations/agencies/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) })
  },
  customers(): Promise<OperationsCustomer[]> {
    return call("/api/demo/operations/customers")
  },
  saveCustomer(input: CustomerInput, id?: string): Promise<OperationsCustomer> {
    return call(id ? `/api/demo/operations/customers/${encodeURIComponent(id)}` : "/api/demo/operations/customers", { method: id ? "PUT" : "POST", body: JSON.stringify(input) })
  },
  customerDetail(id: string): Promise<{ customer: OperationsCustomer; trials: TrialSummary[]; report: import("@shared/types").UsageReport }> {
    return call(`/api/demo/operations/customers/${encodeURIComponent(id)}`)
  },
  usageReport(): Promise<import("@shared/types").UsageReport> {
    return call("/api/demo/usage")
  },
  productionUsage(): Promise<import("@shared/types").UsageReport> {
    return call("/api/demo/production-usage")
  },
  productionTenants(): Promise<import("@shared/types").ProductionUsageTenant[]> {
    return call("/api/demo/production-usage?view=tenants")
  },
  assignProductionTenant(
    tenantId: string,
    agencyId: string | null,
  ): Promise<{ tenantId: string; agencyId: string | null }> {
    return call("/api/demo/production-usage", {
      method: "PUT",
      body: JSON.stringify({ tenantId, agencyId }),
    })
  },
  assignTrial(id: string, agencyId: string | null): Promise<TrialSummary> {
    return call(`/api/demo/trials/${encodeURIComponent(id)}/assignment`, { method: "PUT", body: JSON.stringify({ agencyId }) })
  },
  trials(): Promise<TrialSummary[]> {
    return call("/api/demo/trials")
  },
  trialLoginInfo(id: string): Promise<TrialLoginInfo> {
    return call(`/api/demo/trials/${encodeURIComponent(id)}`)
  },
  createTrial(input: CreateTrialRequest): Promise<TrialCredentials> {
    return call("/api/demo/trials", { method: "POST", body: JSON.stringify(input) })
  },
  updateTrial(id: string, input: UpdateTrialRequest): Promise<TrialSummary> {
    return call(`/api/demo/trials/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) })
  },
  resetTrialPassword(id: string): Promise<TrialCredentials> {
    return call(`/api/demo/trials/${encodeURIComponent(id)}/reset-password`, { method: "POST" })
  },
  async deleteTrial(id: string): Promise<void> {
    await call(`/api/demo/trials/${encodeURIComponent(id)}`, { method: "DELETE" })
  },
  /** 認証できなければ 401 の ApiClientError */
  trialLogin(email: string, password: string, trialId?: string): Promise<{ email: string; name: string; expiresAt: string }> {
    return call("/api/demo/trial-session", { method: "POST", body: JSON.stringify({ email, password, trialId }) })
  },
  trialSession(trialId?: string): Promise<{ active: true; name: string; expiresAt: string; email: string } | { active: false; message: string }> {
    return call(`/api/demo/trial-session${trialId ? `?trial=${encodeURIComponent(trialId)}` : ""}`)
  },
  async trialLogout(): Promise<void> {
    await call("/api/demo/trial-session", { method: "DELETE" })
  },
}
