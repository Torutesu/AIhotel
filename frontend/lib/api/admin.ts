// 運営・管理者向けの API（#91 で index.ts から分割）。
// 実績の取り込み（#82）、ホテル・部屋タイプ・テナントの管理（#81）、一時パスワード・監査ログ（#89）。
// index.ts の api オブジェクトに展開されるので、画面からは api.xxx で呼ぶ。

import type {
  HotelDto as Hotel, RoomType, RoomTypeInput, TenantSummary, AuditLogItem, TemporaryPasswordResult,
  TrialSummary, TrialLoginInfo, CreateTrialRequest, UpdateTrialRequest, TrialCredentials, IpAllowEntry, IpRestrictionSettings
} from "@shared/types"
import { rawBinaryRequest, rawRequest, withDemoFallback, type BinaryDownload } from "./client"
import { ApiClientError, getMockUser, isDemoModeEnabled } from "./client"
import { demoShared, demoSharedStatus } from "./demo-shared"
import { demoAdmin, demoTrials } from "./demo-admin"
import { mockAuditLogs, mockRoomTypes } from "./demo-data"
import { mockOtaAccounts, mockOtaPromotions } from "./demo-ota"
import type { CompetitorPriceCsvRow, OtbCsvRow } from "@/lib/import-csv"
import type { OtaChannelDataCsvRow } from "@/lib/ota-channel-data-csv"
import type {
  CopyableSettingsItem, HotelIntegration, HotelIntegrationInput, IntegrationKind, SetupWorkbookResult,
  IntegrationKeySummary, IssuedIntegrationKey, IntegrationRunsView,
  RoomClosure, RoomClosureInput, GroupBookingsView, GroupBookingInput, GroupBooking, SalesChannel, SalesChannelInput,
  OtaPromotion, OtaPromotionInput, OtaAccount, OtaAccountInput, DayClassOverride, DayClassValue, DailyRoomDataImportRow,
} from "./types"

const sharedOperations = () => isDemoModeEnabled() && !!getMockUser()?.operationsAccess

export const adminEndpoints = {
  // ---- 実績データの取り込み（#82） ----

  /**
   * 日次実績の一括取り込み（MANAGER 以上、1回1,000行まで）。
   * dryRun: true なら検証と件数の集計だけ。不正な行があると 400 で、行ごとのエラーは
   * ApiClientError.fieldErrors（field は "rows.<index>.<項目>"）に入る
   */
  importDailyData(
    hotelId: string,
    rows: Array<{ date: string; soldRooms: number; totalRevenue: number; guests: number | null }>,
    dryRun: boolean,
  ): Promise<{ dryRun: boolean; total: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/daily-data", {
      method: "POST",
      body: JSON.stringify({ hotelId, rows, dryRun }),
    })
  },

  /**
   * 部屋タイプ別の日次実績の一括取り込み（R-4-4。MANAGER 以上、1回1,000行まで）。
   * 任意項目を送らなければ既存の値を残し、null を送れば消す
   */
  importDailyRoomData(
    hotelId: string,
    rows: DailyRoomDataImportRow[],
    dryRun: boolean,
  ): Promise<{ dryRun: boolean; total: number; roomTypes: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/daily-room-data", {
      method: "POST",
      body: JSON.stringify({ hotelId, rows, dryRun }),
    })
  },

  /**
   * チャネル別の日次実績の一括取り込み（R-4-4。MANAGER 以上、1回5,000行まで）。
   * 販売室数・室料売上は送らなければ既存値を残し、null を送れば消す。ADR は backend が算出する
   */
  importOtaChannelData(
    hotelId: string,
    rows: OtaChannelDataCsvRow[],
    dryRun: boolean,
  ): Promise<{ dryRun: boolean; total: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/ota-channel-data", {
      method: "POST",
      body: JSON.stringify({ hotelId, rows, dryRun }),
    })
  },

  /**
   * 口コミ評価点の一括取り込み（F-ANA-04 / R-4-4。MANAGER 以上、1回1,000行まで）。
   * 取得日は月ごとの観測値として月初にそろえ、同じ月・取得元の評価点は上書きされる
   */
  importReviewScores(
    hotelId: string,
    rows: Array<{ capturedDate: string; source: string; score: number; reviewCount?: number | null }>,
    dryRun: boolean,
  ): Promise<{ dryRun: boolean; total: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/review-scores", {
      method: "POST",
      body: JSON.stringify({ hotelId, rows, dryRun }),
    })
  },

  /**
   * 競合価格の一括取り込み（#9。MANAGER 以上、1回5,000行まで）。
   * 同じ競合・同じ日に複数の取得元があれば、人数ごとの最安値にまとめて保存される（aggregated がその件数）
   */
  importCompetitorPrices(
    hotelId: string,
    rows: CompetitorPriceCsvRow[],
    dryRun: boolean,
  ): Promise<{ dryRun: boolean; total: number; aggregated: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/competitor-prices", {
      method: "POST",
      body: JSON.stringify({ hotelId, rows, dryRun }),
    })
  },

  /**
   * OTB（その時点の予約積上室数）の取り込み（#24 E2。MANAGER 以上、1回1,000行まで）。
   * capturedDate を省略すると今日時点の予約数として保存される
   */
  importOtb(
    hotelId: string,
    rows: OtbCsvRow[],
    dryRun: boolean,
    capturedDate?: string,
  ): Promise<{ dryRun: boolean; capturedDate: string; total: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/otb", {
      method: "POST",
      body: JSON.stringify({ hotelId, rows, dryRun, capturedDate }),
    })
  },

  // ---- 初期設定を速くする仕組み（#13） ----

  /** 連携先（PMS・サイトコントローラー）の記録 */
  integrations(hotelId: string): Promise<HotelIntegration[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/integrations?hotelId=${hotelId}`),
      () => []
    )
  },

  saveIntegration(input: HotelIntegrationInput & { hotelId: string }): Promise<HotelIntegration> {
    return rawRequest("/api/v1/settings/integrations", { method: "PUT", body: JSON.stringify(input) })
  },

  deleteIntegration(hotelId: string, kind: IntegrationKind): Promise<void> {
    return rawRequest(`/api/v1/settings/integrations/${kind}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  // ---- 連携キー（#141 — 受け口の最小版。ADMIN と運営だけ） ----

  /** ホテルの連携キーの一覧（失効したものも含む。鍵そのものは返らない） */
  integrationKeys(hotelId: string): Promise<IntegrationKeySummary[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/integration-keys?hotelId=${hotelId}`),
      () => []
    )
  },

  /** 連携キーを発行する。戻り値の key は、この1回しか取り出せない */
  createIntegrationKey(hotelId: string, name: string, expiresInDays?: number): Promise<IssuedIntegrationKey> {
    return rawRequest("/api/v1/settings/integration-keys", {
      method: "POST",
      body: JSON.stringify({ hotelId, name, expiresInDays }),
    })
  },

  /** 連携キーを失効させる（すぐに使えなくなる） */
  revokeIntegrationKey(hotelId: string, id: string): Promise<IntegrationKeySummary> {
    return rawRequest(`/api/v1/settings/integration-keys/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** 受信の記録（#141・#144。ADMIN・MANAGER と運営）。最後に届いた日時と新しい順の記録 */
  integrationRuns(hotelId: string, limit = 50): Promise<IntegrationRunsView> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/integration-runs?hotelId=${hotelId}&limit=${limit}`),
      () => ({
        lastReceivedAt: null,
        lastReceivedByKind: { reservations: null, otb: null, "daily-data": null },
        lastReport: null,
        staleHours: 30,
        stale: false,
        hasActiveKey: false,
        runs: [],
      })
    )
  },

  /** 同じテナントの既存ホテルから設定を複製する（複製先に既にある項目は 400） */
  copyHotelSettings(
    hotelId: string,
    sourceHotelId: string,
    items: CopyableSettingsItem[],
  ): Promise<{ copied: Partial<Record<CopyableSettingsItem, number>> }> {
    return rawRequest("/api/v1/settings/copy-from", {
      method: "POST",
      body: JSON.stringify({ hotelId, sourceHotelId, items }),
    })
  },

  /** 現在の設定を埋めた初期設定シート（Excel） */
  downloadSetupWorkbook(hotelId: string): Promise<BinaryDownload> {
    return rawBinaryRequest(`/api/v1/hotels/${hotelId}/setup-workbook`)
  },

  /** 初期設定シートの取り込み。不正な箇所は ApiClientError.fieldErrors（field は「シート名!行番号」） */
  importSetupWorkbook(hotelId: string, fileBase64: string, dryRun: boolean, partial = false): Promise<SetupWorkbookResult> {
    return rawRequest(`/api/v1/hotels/${hotelId}/setup-workbook`, {
      method: "POST",
      body: JSON.stringify({ fileBase64, dryRun, partial }),
    })
  },

  // ---- ホテル・部屋タイプ・テナント（#81） ----

  /** ホテルの作成（ADMIN 以上）。作成先は呼び出し元のテナント。運営は tenantId を指定する */
  createHotel(input: {
    name: string
    totalRooms: number
    address?: string
    phone?: string
    email?: string
    tenantId?: string
  }): Promise<Hotel> {
    return rawRequest("/api/v1/hotels", { method: "POST", body: JSON.stringify(input) })
  },

  /** ホテルの削除（ADMIN 以上・論理削除） */
  deleteHotel(hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/hotels/${hotelId}`, { method: "DELETE" })
  },

  roomTypes(hotelId: string): Promise<RoomType[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/room-types?hotelId=${hotelId}`),
      () => mockRoomTypes(hotelId)
    )
  },

  /** 部屋タイプの登録（MANAGER 以上）。削除済みの同じコードは復活する */
  createRoomType(hotelId: string, input: RoomTypeInput): Promise<RoomType> {
    return rawRequest("/api/v1/settings/room-types", {
      method: "POST",
      body: JSON.stringify({ hotelId, ...input }),
    })
  },

  updateRoomType(id: string, hotelId: string, input: Partial<RoomTypeInput>): Promise<RoomType> {
    return rawRequest(`/api/v1/settings/room-types/${id}?hotelId=${hotelId}`, {
      method: "PUT",
      body: JSON.stringify(input),
    })
  },

  deleteRoomType(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/room-types/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** 販売停止（故障・改装・休館 — はいむるぶし導入計画 P1-3）。既定は30日前から先 */
  roomClosures(hotelId: string): Promise<RoomClosure[]> {
    return withDemoFallback(() => rawRequest(`/api/v1/settings/room-closures?hotelId=${hotelId}`), () => [])
  },

  createRoomClosure(hotelId: string, input: RoomClosureInput): Promise<RoomClosure> {
    return rawRequest("/api/v1/settings/room-closures", { method: "POST", body: JSON.stringify({ hotelId, ...input }) })
  },

  updateRoomClosure(id: string, hotelId: string, input: RoomClosureInput): Promise<RoomClosure> {
    return rawRequest(`/api/v1/settings/room-closures/${id}`, { method: "PUT", body: JSON.stringify({ hotelId, ...input }) })
  },

  deleteRoomClosure(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/room-closures/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** 日の区分の指定（休前日・休日・平日）。from〜to（yyyy-MM-dd、両端を含む） */
  dayClasses(hotelId: string, from: string, to: string): Promise<DayClassOverride[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/day-classes?hotelId=${hotelId}&from=${from}&to=${to}`),
      () => [],
    )
  },

  /** 1日の区分を指定する（MANAGER 以上）。dayClass: null で指定を外して自動に戻す */
  setDayClass(hotelId: string, date: string, dayClass: DayClassValue | null, note?: string | null): Promise<DayClassOverride | { date: string; dayClass: null }> {
    return rawRequest("/api/v1/settings/day-classes", {
      method: "PUT",
      body: JSON.stringify({ hotelId, date, dayClass, note: note ?? null }),
    })
  },

  /** 団体（P1-4）。既定は30日前から先に泊まる団体。実予約（団体コードで照合）と使う wash 率つき */
  groupBookings(hotelId: string): Promise<GroupBookingsView> {
    return withDemoFallback(() => rawRequest(`/api/v1/settings/groups?hotelId=${hotelId}`), () => ({ groups: [], historicalWashRates: {}, groupTypes: [] }))
  },

  createGroupBooking(hotelId: string, input: GroupBookingInput): Promise<GroupBooking> {
    return rawRequest("/api/v1/settings/groups", { method: "POST", body: JSON.stringify({ hotelId, ...input }) })
  },

  updateGroupBooking(id: string, hotelId: string, input: GroupBookingInput): Promise<GroupBooking> {
    return rawRequest(`/api/v1/settings/groups/${id}`, { method: "PUT", body: JSON.stringify({ hotelId, ...input }) })
  },

  deleteGroupBooking(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/groups/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** 販売チャネルのマスタ（P1-5・A-06） */
  salesChannels(hotelId: string): Promise<SalesChannel[]> {
    return withDemoFallback(() => rawRequest(`/api/v1/settings/sales-channels?hotelId=${hotelId}`), () => [])
  },

  createSalesChannel(hotelId: string, input: SalesChannelInput): Promise<SalesChannel> {
    return rawRequest("/api/v1/settings/sales-channels", { method: "POST", body: JSON.stringify({ hotelId, ...input }) })
  },

  updateSalesChannel(id: string, hotelId: string, input: SalesChannelInput): Promise<SalesChannel> {
    return rawRequest(`/api/v1/settings/sales-channels/${id}`, { method: "PUT", body: JSON.stringify({ hotelId, ...input }) })
  },

  deleteSalesChannel(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/sales-channels/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** OTA 販促（c分析06）。既定は実施期間が1年前以降に終わる販促。前年の参加つき */
  otaPromotions(hotelId: string): Promise<OtaPromotion[]> {
    return withDemoFallback(() => rawRequest(`/api/v1/settings/ota-promotions?hotelId=${hotelId}`), () => mockOtaPromotions())
  },

  createOtaPromotion(hotelId: string, input: OtaPromotionInput): Promise<OtaPromotion> {
    return rawRequest("/api/v1/settings/ota-promotions", { method: "POST", body: JSON.stringify({ hotelId, ...input }) })
  },

  updateOtaPromotion(id: string, hotelId: string, input: OtaPromotionInput): Promise<OtaPromotion> {
    return rawRequest(`/api/v1/settings/ota-promotions/${id}`, { method: "PUT", body: JSON.stringify({ hotelId, ...input }) })
  },

  deleteOtaPromotion(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/ota-promotions/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** OTA のアカウント（取得元）。取得の結果・パスワードの期限・取り直しの依頼 */
  otaAccounts(hotelId: string): Promise<OtaAccount[]> {
    return withDemoFallback(() => rawRequest(`/api/v1/settings/ota-accounts?hotelId=${hotelId}`), () => mockOtaAccounts())
  },

  /** チャネルごとに登録・更新（同じチャネルがあれば更新） */
  saveOtaAccount(hotelId: string, input: OtaAccountInput): Promise<OtaAccount> {
    return rawRequest("/api/v1/settings/ota-accounts", { method: "PUT", body: JSON.stringify({ hotelId, ...input }) })
  },

  deleteOtaAccount(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/ota-accounts/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** 取得 PC に、その OTA の取り直しを頼む */
  requestOtaRefresh(id: string, hotelId: string): Promise<OtaAccount> {
    return rawRequest(`/api/v1/settings/ota-accounts/${id}/refresh?hotelId=${hotelId}`, { method: "POST" })
  },

  /** テナント一覧（運営のみ） */
  tenants(includeTrials = false): Promise<TenantSummary[]> {
    const query = includeTrials ? "?includeTrials=true" : ""
    return withDemoFallback(() => rawRequest(`/api/v1/platform/tenants${query}`), () => demoAdmin.tenants())
  },

  createTenant(input: { name: string; code: string }): Promise<TenantSummary> {
    return withDemoFallback(
      () => rawRequest("/api/v1/platform/tenants", { method: "POST", body: JSON.stringify(input) }),
      () => demoAdmin.createTenant(input),
    )
  },

  /** テナントの名称変更・契約停止（isActive: false）／再開（運営のみ） */
  updateTenant(id: string, input: { name?: string; isActive?: boolean }): Promise<TenantSummary> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/platform/tenants/${id}`, { method: "PUT", body: JSON.stringify(input) }),
      () => demoAdmin.updateTenant(id, input),
    )
  },

  /** IP 制限で締め出されたテナントの復旧（運営のみ — #12）。許可リストは残し、制限だけを無効にする */
  disableTenantIpRestriction(id: string): Promise<void> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/platform/tenants/${id}/disable-ip-restriction`, { method: "POST" }),
      () => demoAdmin.disableTenantIpRestriction(id),
    )
  },

  // ---- IP 制限（テナントの管理者 — #12） ----

  /** 自テナントの IP 制限の設定と、呼び出した本人のアクセス元 IP */
  ipRestriction(): Promise<IpRestrictionSettings> {
    return withDemoFallback(() => rawRequest("/api/v1/settings/ip-restriction"), () => demoAdmin.ipRestriction())
  },

  /** IP 制限の保存。有効にするとき、自分のアクセス元が許可リストに無ければ 400（締め出し防止） */
  updateIpRestriction(input: { enabled: boolean; entries: IpAllowEntry[] }): Promise<IpRestrictionSettings> {
    return withDemoFallback(
      () => rawRequest("/api/v1/settings/ip-restriction", { method: "PUT", body: JSON.stringify(input) }),
      () => demoAdmin.updateIpRestriction(input),
    )
  },

  // ---- トライアル（デモ）アカウント（運営のみ） ----

  async trialLoginInfo(id: string): Promise<TrialLoginInfo> {
    if ((await demoSharedStatus()).shared) return demoShared.trialLoginInfo(id)
    throw new ApiClientError(400, "ログイン情報の再表示にはデモの共有保存が必要です")
  },

  /** トライアルの一覧（期限の近い順） */
  trials(): Promise<TrialSummary[]> {
    if (sharedOperations()) return demoShared.trials()
    return withDemoFallback(() => rawRequest("/api/v1/platform/trials"), () => demoTrials.trials())
  },

  /** トライアルの発行。デモデータ入りの専用ホテルとログイン ID を作る。パスワードはこの戻り値でしか得られない */
  createTrial(input: CreateTrialRequest): Promise<TrialCredentials> {
    if (sharedOperations()) return demoShared.createTrial(input)
    return withDemoFallback(
      () => rawRequest("/api/v1/platform/trials", { method: "POST", body: JSON.stringify(input) }),
      () => demoTrials.createTrial(input),
    )
  },

  /** 名前・メモの変更、停止／再開、期限の延長 */
  updateTrial(id: string, input: UpdateTrialRequest): Promise<TrialSummary> {
    if (sharedOperations()) return demoShared.updateTrial(id, input)
    return withDemoFallback(
      () => rawRequest(`/api/v1/platform/trials/${id}`, { method: "PUT", body: JSON.stringify(input) }),
      () => demoTrials.updateTrial(id, input),
    )
  },

  /** ログイン用パスワードの再発行。新しいパスワードはこの戻り値でしか得られない */
  resetTrialPassword(id: string): Promise<TrialCredentials> {
    if (sharedOperations()) return demoShared.resetTrialPassword(id)
    return withDemoFallback(
      () => rawRequest(`/api/v1/platform/trials/${id}/reset-password`, { method: "POST" }),
      () => demoTrials.resetTrialPassword(id),
    )
  },

  /** トライアルの削除（デモデータごと消す） */
  deleteTrial(id: string): Promise<void> {
    if (sharedOperations()) return demoShared.deleteTrial(id)
    return withDemoFallback(
      () => rawRequest(`/api/v1/platform/trials/${id}`, { method: "DELETE" }),
      () => demoTrials.deleteTrial(id),
    )
  },

  /**
   * 一時パスワードの発行（ADMIN / MANAGER — #89）。メール送信が有効なら本人にメールで届き、
   * 戻り値の temporaryPassword は null。届けられなかったときだけ、この戻り値で1回だけ得られる
   */
  resetUserPassword(id: string): Promise<TemporaryPasswordResult> {
    return rawRequest(`/api/v1/users/${id}/reset-password`, { method: "POST" })
  },

  resetUserPasswordManually(id: string, hotelId: string): Promise<TemporaryPasswordResult> {
    return rawRequest(`/api/v1/users/${id}/reset-password-manual`, { method: "POST", body: JSON.stringify({ hotelId }) })
  },

  /** 利用者の多要素認証を外す（端末をなくしたとき — 21-3・23-2）。権限は一時パスワードの発行と同じ */
  async resetUserMfa(id: string): Promise<void> {
    await rawRequest(`/api/v1/users/${id}/reset-mfa`, { method: "POST" })
  },

  /** 監査ログ（ADMIN 以上 — #89）。nextCursor を cursor に渡すと続きを取れる */
  auditLogs(params: {
    hotelId: string
    action?: string
    from?: string
    to?: string
    cursor?: string
  }): Promise<{ items: AuditLogItem[]; nextCursor: string | null }> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value) query.set(key, value)
    return withDemoFallback(
      () => rawRequest(`/api/v1/audit-logs?${query.toString()}`),
      () => mockAuditLogs(params.action)
    )
  },

  /** 運営だけが見る監査ログ（R-3-10）。tenantId を省略するとテナントに属さない記録 */
  platformAuditLogs(params: {
    tenantId?: string
    action?: string
    from?: string
    to?: string
    cursor?: string
  }): Promise<{ items: AuditLogItem[]; nextCursor: string | null }> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value) query.set(key, value)
    return withDemoFallback(
      () => rawRequest(`/api/v1/platform/audit-logs?${query.toString()}`),
      () => ({ items: [], nextCursor: null })
    )
  },
}
