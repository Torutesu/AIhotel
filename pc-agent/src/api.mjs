// @ts-check
// レブストの受け口への送信。通信の失敗・サーバーの一時的な失敗（5xx・429）は待って送り直す。
// 400（データの誤り）・401（鍵が無効）・403（IP 制限・別のホテル）は送り直しても同じなので、すぐ失敗にする

export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, retryable: boolean, errors?: { field?: string, message?: string }[] }} info
   */
  constructor(message, info) {
    super(message)
    this.status = info.status
    this.retryable = info.retryable
    this.errors = info.errors ?? []
  }
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @typedef {{
 *   baseUrl: string,
 *   key: string,
 *   timeoutMs?: number,
 *   retries?: number,
 *   retryDelaysMs?: number[],
 *   fetchImpl?: typeof fetch,
 *   sleepImpl?: (ms: number) => Promise<void>,
 * }} ApiOptions
 */

/**
 * @param {ApiOptions} options
 */
export function createApi(options) {
  const base = options.baseUrl.replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const wait = options.sleepImpl ?? sleep
  const delays = options.retryDelaysMs ?? [2_000, 10_000, 30_000]
  const retries = options.retries ?? delays.length

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {unknown} [body]
   * @returns {Promise<any>}
   */
  async function request(method, path, body) {
    /** @type {ApiError | null} */
    let last = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        const retryAfter = last?.status === 429 ? 60_000 : 0
        await wait(Math.max(delays[Math.min(attempt - 1, delays.length - 1)], retryAfter))
      }
      try {
        const res = await fetchImpl(`${base}${path}`, {
          method,
          redirect: 'manual',
          headers: {
            Authorization: `Bearer ${options.key}`,
            Accept: 'application/json',
            ...(body !== undefined && { 'Content-Type': 'application/json' }),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
        })
        /** @type {any} */
        let json = null
        try {
          json = await res.json()
        } catch {
          json = null
        }
        if (res.ok && json?.success === true && json.data != null) {
          const payload = /** @type {Record<string, any>} */ (body)
          if (!path.endsWith('/site-controller-rates') ||
              (json.data.runId === payload.runId && json.data.rows === payload.rows.length &&
                (payload.dryRun === true ? json.data.dryRun === true : json.data.dryRun !== true))) return json.data
        }
        if (res.ok || (res.status >= 300 && res.status < 400)) {
          throw new ApiError('レブストの受領確認ができません', { status: res.status, retryable: true })
        }
        const retryable = res.status >= 500 || res.status === 429 || res.status === 408
        const message = json?.error ?? `サーバーが ${res.status} を返しました`
        last = new ApiError(message, { status: res.status, retryable, errors: json?.errors })
        if (!retryable) throw last
      } catch (error) {
        if (error instanceof ApiError && !error.retryable) throw error
        if (!(error instanceof ApiError)) {
          // 通信の失敗（回線断・名前解決・タイムアウト）
          const reason = error instanceof Error ? error.message : String(error)
          last = new ApiError(`レブストに接続できません（${reason}）`, { retryable: true })
        } else {
          last = error
        }
      }
    }
    throw last ?? new ApiError('送信に失敗しました', { retryable: true })
  }

  return {
    /** 鍵と回線の確認 @returns {Promise<{ hotelId: string, hotelName: string, serverTime: string, otaRefreshRequests?: unknown[], otaScheduledChannels?: unknown[] }>} */
    status: () => request('GET', '/api/v1/integrations/status'),
    /** @param {string} path @param {Record<string, unknown>} body */
    post: (path, body) => request('POST', path, body),
    /**
     * 実行の報告
     * @param {{ status: 'SUCCEEDED' | 'FAILED' | 'ABORTED', startedAt: string, finishedAt: string, message: string }} report
     */
    report: (report) => request('POST', '/api/v1/integrations/runs', { ...report, message: report.message.slice(0, 500) }),
  }
}
