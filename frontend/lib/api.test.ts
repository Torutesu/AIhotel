import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { resetDemoSharedStatus } from "./api/demo-shared"
beforeEach(() => resetDemoSharedStatus())

import {
  AUTH_EXPIRED_EVENT,
  ApiClientError,
  api,
  clearTokens,
  getAccessToken,
  getRefreshToken,
  isDemoModeEnabled,
  storeTokens,
} from "./api"

/** `{success: true, data}` のエンベロープを返す Response */
function ok(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => ({ success: true, data }),
  } as Response
}

/** `{success: false, error}` のエンベロープを返す Response */
function fail(status: number, error = "エラー", headers: HeadersInit = {}): Response {
  return {
    ok: false,
    status,
    headers: new Headers(headers),
    json: async () => ({ success: false, error }),
  } as Response
}

/** API 中継（app/api/[...path]/route.ts）がバックエンドに到達できなかったときの Response */
function proxyUnreachable(): Response {
  return fail(502, "バックエンドに接続できません", { "x-backend-unreachable": "1" })
}

const TOKENS = { accessToken: "new-access", refreshToken: "new-refresh" }

describe("isDemoModeEnabled（デモモードは opt-in）", () => {
  it("NEXT_PUBLIC_DEMO_MODE が未設定なら無効", () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", undefined as unknown as string)
    expect(isDemoModeEnabled()).toBe(false)
  })

  it('"true" のときだけ有効', () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
    expect(isDemoModeEnabled()).toBe(true)
  })

  it("値の綴り違い・大文字・1 などは無効側に倒す", () => {
    for (const value of ["ture", "TRUE", "True", "1", "yes", ""]) {
      vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", value)
      expect(isDemoModeEnabled(), `"${value}" は無効であるべき`).toBe(false)
    }
  })
})

describe("トークンの保存と破棄", () => {
  it("保存したトークンを読み出せる", () => {
    storeTokens("a", "r")
    expect(getAccessToken()).toBe("a")
    expect(getRefreshToken()).toBe("r")
  })

  it("clearTokens で両方消える", () => {
    storeTokens("a", "r")
    clearTokens()
    expect(getAccessToken()).toBeNull()
    expect(getRefreshToken()).toBeNull()
  })
})

describe("アクセストークンのリフレッシュ（single-flight — F-2）", () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    storeTokens("expired-access", "valid-refresh")
    fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    clearTokens()
  })

  it.each(["logout", "login"])("古い更新成功が別タブの%sを上書きしない", async action => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/auth/refresh")) {
        if (action === "logout") clearTokens()
        else storeTokens("second-access", "second-refresh")
        return ok({ tokens: TOKENS })
      }
      return (init?.headers as Record<string, string>).Authorization === "Bearer second-access"
        ? ok([]) : fail(401)
    })
    if (action === "logout") await expect(api.hotels()).rejects.toMatchObject({ status: 401 })
    else await expect(api.hotels()).resolves.toEqual([])
    expect(getAccessToken()).toBe(action === "logout" ? null : "second-access")
    expect(getRefreshToken()).toBe(action === "logout" ? null : "second-refresh")
  })

  it("並列の 401 でもリフレッシュは1回しか実行しない", async () => {
    const refreshCalls: string[] = []
    let refreshResolve: (() => void) | null = null
    const refreshGate = new Promise<void>((resolve) => {
      refreshResolve = resolve
    })

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/auth/refresh")) {
        refreshCalls.push(String(init?.body))
        // 3本の元リクエストが全て 401 を受け取るまでリフレッシュを完了させない
        await refreshGate
        return ok({ tokens: TOKENS })
      }
      // 更新後のトークンを持っていれば成功、まだ古ければ 401
      const authorization = (init?.headers as Record<string, string>)?.Authorization
      return authorization === `Bearer ${TOKENS.accessToken}` ? ok([]) : fail(401, "認証エラー")
    })

    const inFlight = Promise.all([api.hotels(), api.hotels(), api.hotels()])
    // 3本とも 401 を受けてリフレッシュ待ちに入ってからゲートを開ける
    await vi.waitFor(() => expect(refreshCalls.length).toBeGreaterThan(0))
    refreshResolve!()
    await inFlight

    expect(refreshCalls).toHaveLength(1)
    expect(refreshCalls[0]).toContain("valid-refresh")
    expect(getAccessToken()).toBe(TOKENS.accessToken)
  })

  it("リフレッシュ成功後は新しいトークンで元のリクエストを1度だけ再試行する", async () => {
    const paths: string[] = []
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      paths.push(url)
      if (url.includes("/auth/refresh")) return ok({ tokens: TOKENS })
      const authorization = (init?.headers as Record<string, string>)?.Authorization
      if (authorization === `Bearer ${TOKENS.accessToken}`) return ok([{ id: "h1" }])
      return fail(401)
    })

    await expect(api.hotels()).resolves.toEqual([{ id: "h1" }])
    // 元リクエスト → リフレッシュ → 再試行 の3回
    expect(paths).toHaveLength(3)
    expect(paths[1]).toContain("/api/v1/auth/refresh")
  })

  it("サーバーがリフレッシュを拒否したら auth:expired を発火しトークンを破棄する", async () => {
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/auth/refresh") ? fail(401, "リフレッシュトークンが無効です") : fail(401)
    )

    await expect(api.hotels()).rejects.toBeInstanceOf(ApiClientError)

    expect(onExpired).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBeNull()
    expect(getRefreshToken()).toBeNull()
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("別タブが先に回転させたトークンは、拒否されても新しいトークンを消さない", async () => {
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/auth/refresh")) {
        // このタブの更新がサーバーへ往復している間に、別タブの更新が先に成功した状態
        storeTokens("other-access", "other-refresh")
        return fail(401, "無効なリフレッシュトークンです")
      }
      const authorization = (init?.headers as Record<string, string>)?.Authorization
      return authorization === "Bearer other-access" ? ok([{ id: "h1" }]) : fail(401)
    })

    await expect(api.hotels()).resolves.toEqual([{ id: "h1" }])

    expect(onExpired).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe("other-access")
    expect(getRefreshToken()).toBe("other-refresh")
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("タブ間ロックを取れた時点で別タブの新しいトークンがあれば再送しない", async () => {
    const originalLocks = Object.getOwnPropertyDescriptor(window.navigator, "locks")
    const requestLock = vi.fn(async (_name: string, callback: () => Promise<boolean>) => {
      // ロック待ちの間に別タブが回転を終えた状態
      storeTokens("other-access", "other-refresh")
      return callback()
    })
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: { request: requestLock } })
    const refreshBodies: string[] = []
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/auth/refresh")) {
        refreshBodies.push(String(init?.body))
        return fail(401)
      }
      const authorization = (init?.headers as Record<string, string>)?.Authorization
      return authorization === "Bearer other-access" ? ok([{ id: "h1" }]) : fail(401)
    })

    try {
      await expect(api.hotels()).resolves.toEqual([{ id: "h1" }])
      expect(requestLock).toHaveBeenCalledWith("hrms.auth.refresh", expect.any(Function))
      expect(refreshBodies).toHaveLength(0)
    } finally {
      if (originalLocks) Object.defineProperty(window.navigator, "locks", originalLocks)
      else Reflect.deleteProperty(window.navigator, "locks")
    }
  })

  it("リフレッシュトークンが無い場合もその場で auth:expired を発火する", async () => {
    clearTokens()
    storeTokens("expired-access", "")
    localStorage.removeItem("hrms.refreshToken")
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async () => fail(401))

    await expect(api.hotels()).rejects.toBeInstanceOf(ApiClientError)

    expect(onExpired).toHaveBeenCalledTimes(1)
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("ネットワーク到達不可のリフレッシュではトークンを破棄しない（失効とは限らない）", async () => {
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/auth/refresh")) throw new TypeError("Failed to fetch")
      return fail(401)
    })

    const err = await api.hotels().catch((e) => e)

    expect(err).toBeInstanceOf(ApiClientError)
    expect(err.status).toBe(0)
    expect(err.isBackendUnreachable).toBe(true)
    expect(onExpired).not.toHaveBeenCalled()
    expect(getRefreshToken()).toBe("valid-refresh")
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("中継がバックエンド到達不能を返したリフレッシュでもトークンを破棄しない", async () => {
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/auth/refresh") ? proxyUnreachable() : fail(401)
    )

    const err = await api.hotels().catch((e) => e)

    expect(err).toBeInstanceOf(ApiClientError)
    expect(err.status).toBe(0)
    expect(err.isBackendUnreachable).toBe(true)
    expect(onExpired).not.toHaveBeenCalled()
    expect(getRefreshToken()).toBe("valid-refresh")
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("リフレッシュが一時的なサーバーエラーなら 401 に見せかけずトークンを残す", async () => {
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/auth/refresh") ? fail(503, "認証サービスが一時的に利用できません") : fail(401)
    )

    const err = await api.hotels().catch((e) => e)

    expect(err).toBeInstanceOf(ApiClientError)
    expect(err.status).toBe(503)
    expect(err.message).toBe("認証サービスが一時的に利用できません")
    expect(onExpired).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe("expired-access")
    expect(getRefreshToken()).toBe("valid-refresh")
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("リフレッシュの403はトークン失効と混同せずトークンを残す", async () => {
    const onExpired = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/auth/refresh") ? fail(403, "このIPアドレスからは利用できません") : fail(401)
    )

    const err = await api.hotels().catch((e) => e)

    expect(err).toBeInstanceOf(ApiClientError)
    expect(err.status).toBe(403)
    expect(err.message).toBe("このIPアドレスからは利用できません")
    expect(onExpired).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe("expired-access")
    expect(getRefreshToken()).toBe("valid-refresh")
    window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  })

  it("ログイン自体の 401 はリフレッシュせずそのまま失敗させる", async () => {
    const paths: string[] = []
    fetchMock.mockImplementation(async (url: string) => {
      paths.push(url)
      return fail(401, "メールアドレスまたはパスワードが正しくありません")
    })

    await expect(api.login("user@example.com", "wrong")).rejects.toThrow(
      "メールアドレスまたはパスワードが正しくありません"
    )
    expect(paths).toHaveLength(1)
    expect(paths.some((p) => p.includes("/auth/refresh"))).toBe(false)
  })
})

describe("エラー変換", () => {
  it("バックエンドに到達できない場合は isBackendUnreachable を立てる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch")
      })
    )
    const error = await api.hotels().catch((e) => e)
    expect(error).toBeInstanceOf(ApiClientError)
    expect((error as ApiClientError).isBackendUnreachable).toBe(true)
    expect((error as ApiClientError).status).toBe(0)
  })

  it("中継がバックエンド到達不能を返した場合も isBackendUnreachable を立てる", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => proxyUnreachable()))
    const error = await api.hotels().catch((e) => e)
    expect(error).toBeInstanceOf(ApiClientError)
    expect((error as ApiClientError).isBackendUnreachable).toBe(true)
  })

  it("バックエンド自身が返した 502 は到達不能として扱わない", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fail(502, "上流のエラー")))
    const error = await api.hotels().catch((e) => e)
    expect(error).toBeInstanceOf(ApiClientError)
    expect((error as ApiClientError).isBackendUnreachable).toBe(false)
    expect((error as ApiClientError).message).toBe("上流のエラー")
  })

  it("共通のデモパスワードではログインできない", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
    vi.stubGlobal("fetch", vi.fn(async (url) => url === "/api/demo/status" ? ok({shared: false, adminConsole: false, adminConfigured: false}) : proxyUnreachable()))
    await expect(api.login("admin@demo-hotel.example.com", "Admin1234")).rejects.toThrow(
      "メールアドレスまたはパスワードが正しくありません"
    )
  })

  it("共有保存の障害をパスワード誤りに置き換えない", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    vi.stubGlobal("fetch", vi.fn(async () => proxyUnreachable()))
    await expect(api.login("platform@example.com", "Admin1234")).rejects.toThrow(
      "バックエンドに接続できません"
    )
  })

  it("デモモードが無効なら中継の到達不能はそのままエラーにする", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "")
    vi.stubGlobal("fetch", vi.fn(async () => proxyUnreachable()))
    await expect(api.login("admin@demo-hotel.example.com", "Admin1234")).rejects.toThrow(
      "バックエンドに接続できません"
    )
  })

  it("デモモードが無効ならモックへフォールバックせずエラーを投げる", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch")
      })
    )
    await expect(api.dashboardKpi("demo-hotel-001", 2026, 9)).rejects.toBeInstanceOf(ApiClientError)
  })

  it("エンベロープのエラーメッセージをそのまま例外にする", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fail(403, "このホテルへのアクセス権がありません")))
    await expect(api.hotels()).rejects.toThrow("このホテルへのアクセス権がありません")
  })
})

describe("デモモード（バックエンド未接続）", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
    vi.stubGlobal("fetch", vi.fn(async () => proxyUnreachable()))
  })

  it("画面が読み込む API はすべてサンプルで返り、エラーにならない", async () => {
    const hotelId = "demo-hotel-001"
    const reads: Array<[string, () => Promise<unknown>]> = [
      ["hotels", () => api.hotels()],
      ["dashboardKpi", () => api.dashboardKpi(hotelId, 2026, 9)],
      ["kpiComparison", () => api.kpiComparison(hotelId, 2026, 9)],
      ["alerts", () => api.alerts(hotelId, 4)],
      ["aiSummary", () => api.aiSummary(hotelId)],
      ["pricingCalendar", () => api.pricingCalendar(hotelId, 2026, 9)],
      ["pricingCalendar（タイプ別）", () => api.pricingCalendar(hotelId, 2026, 9, "mock-room-type-1")],
      ["pricingStrategy", () => api.pricingStrategy(hotelId)],
      ["pricingLocks", () => api.pricingLocks(hotelId)],
      ["pricingSimulation", () => api.pricingSimulation(hotelId, 2026, 9)],
      ["events", () => api.events(hotelId)],
      ["bookingCurve", () => api.bookingCurve(hotelId, "2026-09-10")],
      ["competitorPrices", () => api.competitorPrices(hotelId, "2026-09-01", "2026-09-30")],
      ["monthlyTrend", () => api.monthlyTrend(hotelId, 2026)],
      ["competitorAnalysis", () => api.competitorAnalysis(hotelId, "2026-09-01", "2026-09-30")],
      ["channelBreakdown", () => api.channelBreakdown(hotelId, 2026, 9)],
      ["roomTypeBreakdown", () => api.roomTypeBreakdown(hotelId, 2026, 9)],
      ["dayOfWeekBreakdown", () => api.dayOfWeekBreakdown(hotelId, 2026, 9)],
      ["reviewScores", () => api.reviewScores(hotelId)],
      ["priceRanks", () => api.priceRanks(hotelId)],
      ["hotelSetupStatus", () => api.hotelSetupStatus(hotelId)],
      ["budgets", () => api.budgets(hotelId, 2026)],
      ["competitorSettings", () => api.competitorSettings(hotelId)],
      ["competitorFetchStatus", () => api.competitorFetchStatus(hotelId)],
      ["users", () => api.users(hotelId)],
      ["integrations", () => api.integrations(hotelId)],
      ["roomTypes", () => api.roomTypes(hotelId)],
      ["auditLogs", () => api.auditLogs({ hotelId })],
      ["getPreferences", () => api.getPreferences(hotelId)],
    ]
    for (const [name, read] of reads) {
      await expect(read(), name).resolves.toBeDefined()
    }
  })

  it("サンプルの内訳は月の実績と合う（曜日別の販売室数の合計＝月の販売室数）", async () => {
    const kpi = await api.dashboardKpi("demo-hotel-001", 2026, 8)
    const byDay = await api.dayOfWeekBreakdown("demo-hotel-001", 2026, 8)
    expect(byDay.days).toHaveLength(7)
    expect(byDay.days.reduce((sum, d) => sum + d.soldRooms, 0)).toBe(kpi.summary.soldRooms)
    const budgets = await api.budgets("demo-hotel-001", 2026)
    expect(budgets.months).toHaveLength(12)
  })

  it("アラートを解決済みにすると一覧から外れる", async () => {
    const before = await api.alerts("demo-hotel-001", 4)
    const target = before[0]
    const updated = await api.updateAlertStatus(target.id, "demo-hotel-001", "RESOLVED")
    expect(updated.status).toBe("RESOLVED")
    const after = await api.alerts("demo-hotel-001", 4)
    expect(after.map((a) => a.id)).not.toContain(target.id)
  })

  it("イベントは追加・削除と同じく編集もデモのデータに反映する", async () => {
    const [target] = await api.events("demo-hotel-001")
    const updated = await api.updateEvent(target.id, "demo-hotel-001", { name: "改名した大会", startDate: "2026-11-03", endDate: "2026-11-04" })
    expect(updated).toMatchObject({ id: target.id, name: "改名した大会", type: target.type })
    expect(new Date(updated.startDate).toISOString()).toBe("2026-11-03T00:00:00.000Z")
    const after = await api.events("demo-hotel-001")
    expect(after.find((e) => e.id === target.id)?.name).toBe("改名した大会")
    await expect(api.updateEvent("no-such-event", "demo-hotel-001", { name: "x" })).rejects.toThrow("イベントが見つかりません")
  })

  it("サンプルを用意していない保存は、デモ表示中で保存できないことを伝える", async () => {
    await expect(api.saveBudgets({ hotelId: "demo-hotel-001", year: 2026, months: [] })).rejects.toThrow(
      "デモ表示中のため保存できません"
    )
  })

  it("ファイル出力は、デモ表示中で出力できないことを伝える", async () => {
    await expect(api.monthlyReport("demo-hotel-001", 2026, 9, "pdf")).rejects.toThrow(
      "デモ表示中のためファイルを出力できません"
    )
  })

  it("デモモードが無効なら保存の失敗は従来どおり「バックエンドに接続できません」", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "")
    await expect(api.saveBudgets({ hotelId: "demo-hotel-001", year: 2026, months: [] })).rejects.toThrow(
      "バックエンドに接続できません"
    )
  })
})


describe("共有保存のログイン", () => {
  beforeEach(async () => {
    const { resetDemoSharedStatus } = await import("./api/demo-shared")
    resetDemoSharedStatus()
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
  })

  it("運営用 URL ではサーバーが認証した場合だけ運営になる", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/api/demo/status") return ok({ shared: true })
      if (url === "/api/demo/admin/session") return ok({ loggedIn: true, email: "owner@example.test", identity: { id: "platform", role: "PLATFORM_ADMIN", name: "全体管理者", email: "owner@example.test" } })
      return proxyUnreachable()
    })
    vi.stubGlobal("fetch", fetcher)
    const result = await api.login("owner@example.test", "test-only-password")
    expect(result.user.role).toBe("PLATFORM_ADMIN")
    expect(fetcher).toHaveBeenCalledWith("/api/demo/admin/session", expect.objectContaining({
      body: JSON.stringify({ email: "owner@example.test", password: "test-only-password" }),
    }))
  })

  it("配布用 URL では運営 API を呼ばずトライアルを認証する", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "")
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/api/demo/status") return ok({ shared: true })
      if (url === "/api/demo/trial-session") return ok({ name: "お客様", expiresAt: "2026-10-28" })
      return proxyUnreachable()
    })
    vi.stubGlobal("fetch", fetcher)
    const result = await api.login("trial@example.test", "test-only-password")
    expect(result.user.role).toBe("ADMIN")
    expect(result.user.trial?.expiresAt).toBe("2026-10-28")
    expect(fetcher.mock.calls.some(([url]) => url === "/api/demo/admin/session")).toBe(false)
  })

  it("運営用 URL でも運営認証が401ならトライアルとして認証する", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/api/demo/status") return ok({ shared: true })
      if (url === "/api/demo/admin/session") return fail(401, "メールアドレスまたはパスワードが正しくありません")
      if (url === "/api/demo/trial-session") return ok({ name: "お客様", expiresAt: "2026-10-28" })
      return proxyUnreachable()
    })
    vi.stubGlobal("fetch", fetcher)
    const result = await api.login("trial@example.test", "test-only-password")
    expect(result.user.role).toBe("ADMIN")
    expect(result.user.trial?.expiresAt).toBe("2026-10-28")
    expect(fetcher.mock.calls.some(([url]) => url === "/api/demo/admin/session")).toBe(true)
    expect(fetcher.mock.calls.some(([url]) => url === "/api/demo/trial-session")).toBe(true)
  })
})

describe("運営セッションの復元", () => {
  it.each([401, 503])("状態 %s では失効と一時障害を区別する", async (status) => {
    const { resetDemoSharedStatus } = await import("./api/demo-shared")
    resetDemoSharedStatus()
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/demo/status") return ok({ shared: true })
      if (url === "/api/demo/admin/session") return ok({ loggedIn: true, email: "owner@example.test", identity: { id: "platform", role: "PLATFORM_ADMIN", name: "全体管理者", email: "owner@example.test" } })
      return proxyUnreachable()
    }))
    await api.login("owner@example.test", "test-only-password")
    vi.stubGlobal("fetch", vi.fn(async () => fail(status)))
    await expect(api.me()).rejects.toMatchObject({ status })
    expect(getAccessToken() !== null).toBe(status === 503)
    expect(localStorage.getItem("hrms.mockUser") !== null).toBe(status === 503)
  })
})

describe("運営コンソールの identity", () => {
  beforeEach(async () => {
    clearTokens()
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    ;(await import("./api/demo-shared")).resetDemoSharedStatus()
  })

  it("代理店をテナント側の管理権限やホテル権限に昇格させない", async () => {
    const identity = { id: "agency-a", role: "AGENCY" as const, name: "Agency A", email: "a@example.test" }
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/demo/status") return ok({ shared: true })
      if (url === "/api/demo/admin/session") return ok({ loggedIn: true, email: identity.email, identity })
      return proxyUnreachable()
    }))
    const result = await api.login(identity.email, "test-only-password")
    expect(result.user.role).toBe("OPERATOR")
    expect(result.user.operationsAccess).toEqual(identity)
    expect(result.user.hotelId).toBeNull()
    expect(result.user.tenantId).toBeNull()
  })

  it("保護された運営APIの401でローカルのログイン状態を失効させる", async () => {
    const { demoShared } = await import("./api/demo-shared")
    storeTokens("old", "old")
    const listener = vi.fn()
    window.addEventListener(AUTH_EXPIRED_EVENT, listener)
    vi.stubGlobal("fetch", vi.fn(async () => fail(401)))
    await expect(demoShared.trials()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledOnce()
    expect(getAccessToken()).toBeNull()
    window.removeEventListener(AUTH_EXPIRED_EVENT, listener)
  })
})
