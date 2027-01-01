"use client"

// 認証コンテキスト（C-6 / X-5）
// アプリ全体にログイン状態・アクセスできるホテル一覧・選択中のホテル（Hotel）を提供する。
// 週末定義（Hotel.weekendDays）など施設ごとの設定はここで保持した hotel を唯一の出所とする（U-6）。
//
// 複数ホテルにアクセスできるユーザー（hotelId が null のユーザー、および運営）は
// ヘッダーのホテル切替で対象を変えられる。選択は URL の ?hotel= に載せて全タブで共有する（X-5）。

import { useSearchParams } from "next/navigation"
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { api, getAccessToken, clearTokens, ApiClientError, AUTH_EXPIRED_EVENT, type Hotel } from "@/lib/api"
import { useAppState } from "@/components/app-state-provider"
import type { User } from "@shared/types"

interface AuthContextValue {
  user: User | null
  hotelId: string | null
  /** 選択中のホテル。週末定義・客室数などの施設設定はこのオブジェクトを参照する（U-6） */
  hotel: Hotel | null
  /** このユーザーが実際にアクセスできるホテル（切替候補 — X-5） */
  hotels: Hotel[]
  /** ホテル切替が意味を持つか（アクセスできるホテルが2件以上） */
  canSwitchHotel: boolean
  /** ホテルを切り替える（URL の ?hotel= を更新する） */
  selectHotel: (hotelId: string) => void
  loading: boolean
  /** セッション復元に失敗したが「未ログイン」と断定できない場合のエラー（再試行可能） */
  sessionNotice?: string | null
  restoreError: string | null
  /** restoreError 状態からのセッション復元の再試行 */
  retryRestore: () => void
  /** 設定タブでホテル設定を保存した後などに、保持している hotel を差し替える */
  setHotel: (hotel: Hotel) => void
  /** ホテルの作成・削除の後に、アクセスできるホテルの一覧を取り直す（#81） */
  reloadHotels: () => Promise<void>
  /** パスワード変更の後などに、保持しているログインユーザーを差し替える（#89） */
  replaceUser: (user: User) => Promise<void>
  /** mfaCode は多要素認証を有効にしている人だけ（2段階目で入れる） */
  login: (email: string, password: string, mfaCode?: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

/**
 * ユーザーがアクセスできるホテルを解決する。
 *
 * - 運営（PLATFORM_ADMIN）は全テナントの全ホテル（GET /hotels が全件を返す）
 * - hotelId が固定されているユーザーは自ホテルのみ（他ホテルは requireHotelAccess が 403）
 * - hotelId が null のユーザーは自テナントの全ホテル（GET /hotels がテナントで絞って返す）
 *
 * ADMIN も #62 以降はテナント管理者なので、GET /hotels は自テナント分しか返さない。
 * ここでロールを特別扱いせず、返ってきた一覧をそのまま候補にする。
 *
 * ホテル一覧を取得できなかった場合は /auth/me が返したホテルだけで動作させる。
 * それも無い場合はエラーにする。0件として扱うと「ホテルが無い」初期設定画面が出て、
 * 一時的な通信エラーなのにホテルを重複して作らせてしまうため（#81）。
 */
async function resolveHotels(user: User & { hotel?: Hotel | null }): Promise<Hotel[]> {
  let hotels: Hotel[]
  try {
    hotels = await api.hotels()
  } catch (err) {
    // 一覧が取れなくても /auth/me のホテルで最低限は動かす（値は捏造しない）
    if (user.hotel) return [user.hotel]
    throw err
  }
  if (user.role !== "PLATFORM_ADMIN" && user.hotelId) {
    return hotels.filter((h) => h.id === user.hotelId)
  }
  return hotels
}

/**
 * 代理店はホテル業務画面を持たない。一時パスワードの変更待ちのユーザーは、
 * バックエンドが /hotels を 403 にするため（#89）、パスワードを変えたあとで取り直す
 */
async function hotelsFor(user: User & { hotel?: Hotel | null }): Promise<Hotel[]> {
  return user.operationsAccess?.role === "AGENCY" || user.mustChangePassword ? [] : resolveHotels(user)
}

export function AuthProvider({ children, initialTrialAccess }: {
  children: ReactNode
  initialTrialAccess?: { trialId: string; token: string }
}) {
  const { hotelParam, setHotelParam } = useAppState()
  const trialParam = useSearchParams().get("trial") ?? initialTrialAccess?.trialId ?? null
  const [user, setUser] = useState<User | null>(null)
  const [hotels, setHotels] = useState<Hotel[]>([])
  const [loading, setLoading] = useState(true)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)
  const generation = useRef(0)
  const backgroundCheck = useRef(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const linkLogin = useRef<{ trialId: string; token: string; pending?: ReturnType<typeof api.loginTrialLink> } | null>(initialTrialAccess ? { ...initialTrialAccess } : null)
  const [restoreAttempt, setRestoreAttempt] = useState(0)

  const retryRestore = useCallback(() => {
    setRestoreError(null)
    setLoading(true)
    setRestoreAttempt((n) => n + 1)
  }, [])

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash.startsWith("#access=")) retryRestore()
    }
    window.addEventListener("hashchange", onHashChange)
    return () => window.removeEventListener("hashchange", onHashChange)
  }, [retryRestore])

  useEffect(() => {
    let cancelled = false
    const version = ++generation.current
    const stale = () => cancelled || version !== generation.current

    async function restore() {
      const background = backgroundCheck.current
      backgroundCheck.current = false
      if (!background) setLoading(true)
      if (process.env.NEXT_PUBLIC_DEMO_MODE === "true" && trialParam && window.location.hash.startsWith("#access=")) {
        linkLogin.current = { trialId: trialParam, token: window.location.hash.slice(8) }
        window.history.replaceState(null, "", window.location.pathname + window.location.search)
      }
      const invitation = linkLogin.current?.trialId === trialParam ? linkLogin.current : null
      try {
        // 個別リンクのCookieを優先し、端末に残る別アカウントの表示情報を引き継がない。
        if (!invitation && (trialParam || !getAccessToken())) {
          const resumed = trialParam ? await api.resumeTrialSession(trialParam) : process.env.NEXT_PUBLIC_DEMO_MODE === "true" && process.env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE === "true" ? await api.resumeOperatorSession() : null
          const resolvedHotels = resumed ? await hotelsFor(resumed.user) : []
          if (stale()) return
          if (trialParam && !resumed) clearTokens()
          setUser(resumed?.user ?? null)
          setHotels(resolvedHotels)
          setRestoreError(null)
          return
        }
        const me = invitation
          ? (await (invitation.pending ??= api.resumeTrialSession(invitation.trialId).then(resumed => resumed ?? api.loginTrialLink(invitation.trialId, invitation.token)))).user
          : await api.me()
        const resolvedHotels = await hotelsFor(me)
        if (stale()) return
        if (invitation) invitation.pending = undefined
        setUser(me)
        setHotels(resolvedHotels)
        setSessionNotice(null)
        setRestoreError(null)
      } catch (err) {
        if (stale()) return
        // 401は未認証、403は権限不足。429・503・ネットワーク断などは
        // トークンを保持したまま再試行可能なエラー状態にする（F-2）。
        if (invitation) {
          invitation.pending = undefined
          setUser(null)
          setHotels([])
          setRestoreError(err instanceof ApiClientError ? err.message : "デモリンクを確認できませんでした。再試行してください")
          return
        }
        const status = err instanceof ApiClientError ? err.status : 0
        if (status === 401) {
          setSessionNotice("ログインの有効期限が切れたか、認証情報が変更されました。もう一度ログインしてください")
          clearTokens()
          setUser(null)
          setHotels([])
          setRestoreError(null)
        } else {
          if (status === 403) { setUser(null); setHotels([]) }
          setRestoreError(
            err instanceof ApiClientError && err.message
              ? err.message
              : "セッションの確認に失敗しました",
          )
        }
      } finally {
        if (!stale()) setLoading(false)
      }
    }

    restore()
    return () => {
      cancelled = true
    }
  }, [restoreAttempt, trialParam])

  // リフレッシュトークンも失効した場合、lib/api/ から通知を受けてログイン画面へ戻す（F-2）
  useEffect(() => {
    const onExpired = () => {
      generation.current++
      setSessionNotice("ログインの有効期限が切れました。もう一度ログインしてください")
      setUser(null)
      setHotels([])
      setRestoreError(null)
      setLoading(false)
    }
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
  }, [])

  const login = useCallback(async (email: string, password: string, mfaCode?: string) => {
    const version = ++generation.current
    const result = await api.login(email, password, mfaCode)
    const resolvedHotels = await hotelsFor(result.user)
    if (version !== generation.current) return
    setSessionNotice(null)
    setLoading(false)
    setUser(result.user)
    setHotels(resolvedHotels)
    setRestoreError(null)
  }, [])

  const logout = useCallback(async () => {
    generation.current++
    try { await api.logout() } catch {
      setRestoreError("ログアウトを完了できませんでした。通信を確認し、もう一度ログアウトしてください")
      return
    }
    // ログアウトを待つ間に始まった focus / pageshow 等の復元も破棄する。
    generation.current++
    setSessionNotice(null)
    setLoading(false)
    setUser(null)
    setHotels([])
    setRestoreError(null)
  }, [])

  // 表示中のセッションを定期確認。背景タブでは停止し、復帰時に確認する。
  useEffect(() => {
    if (!user || loading) return
    const revalidate = () => { if (document.visibilityState === "visible") { backgroundCheck.current = true; setRestoreAttempt(n => n + 1) } }
    const interval = window.setInterval(revalidate, 60_000)
    window.addEventListener("focus", revalidate)
    window.addEventListener("pageshow", revalidate)
    document.addEventListener("visibilitychange", revalidate)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener("focus", revalidate)
      window.removeEventListener("pageshow", revalidate)
      document.removeEventListener("visibilitychange", revalidate)
    }
  }, [user, loading, retryRestore])

  const hasUser = user !== null
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "hrms.accessToken" && event.key !== "hrms.mockUser" && event.key !== null) return
      if (!getAccessToken()) {
        generation.current++
        setUser(null); setHotels([]); setRestoreError(null); setLoading(false)
        setSessionNotice("別のタブでログアウトしました。必要ならもう一度ログインしてください")
      } else if (hasUser) {
        // 別のタブのトークン更新は1時間ごとに起きる。画面を読み込み中に戻すと入力中の内容が消えるので、裏で確かめる
        backgroundCheck.current = true
        setRestoreAttempt((n) => n + 1)
      } else retryRestore()
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [hasUser, retryRestore])

  /** URL の ?hotel= が実際にアクセスできるホテルのときだけ採用する（X-5） */
  const hotel = useMemo(() => {
    if (hotels.length === 0) return null
    const selected = hotelParam ? hotels.find((h) => h.id === hotelParam) : undefined
    if (selected) return selected
    if (user?.hotelId) {
      const own = hotels.find((h) => h.id === user.hotelId)
      if (own) return own
    }
    return hotels[0]
  }, [hotels, hotelParam, user])

  const setHotel = useCallback((next: Hotel) => {
    setHotels((prev) => {
      const index = prev.findIndex((h) => h.id === next.id)
      if (index < 0) return [...prev, next]
      const copy = [...prev]
      copy[index] = next
      return copy
    })
  }, [])

  const reloadHotels = useCallback(async () => {
    if (!user) return
    setHotels(await hotelsFor(user))
  }, [user])

  /** パスワード変更の後などにユーザーを差し替え、変更待ちが解けていればホテルも取り直す（#89） */
  const replaceUser = useCallback(async (next: User) => {
    setUser(next)
    setHotels(await hotelsFor(next))
  }, [])

  const selectHotel = useCallback(
    (nextHotelId: string) => {
      setHotelParam(nextHotelId)
    },
    [setHotelParam],
  )

  return (
    <AuthContext.Provider
      value={{
        user,
        hotelId: hotel?.id ?? user?.hotelId ?? null,
        hotel,
        hotels,
        canSwitchHotel: hotels.length > 1,
        selectHotel,
        loading,
        restoreError,
        sessionNotice,
        retryRestore,
        setHotel,
        reloadHotels,
        replaceUser,
        login,
        logout,
      }}
    >
      {/* 別のタブで別の利用者に切り替わったら、前の利用者の入力中の内容を引き継がない */}
      <Fragment key={user?.id ?? ""}>{children}</Fragment>
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error("useAuth は AuthProvider の内側でのみ使用できます")
  }
  return ctx
}
