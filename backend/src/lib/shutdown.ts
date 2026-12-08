import type { Server } from 'http'

// グレースフルシャットダウン（#139・#49-3）。
//
// ECS のローリング更新では、ALB からの登録解除を待ってから SIGTERM が届き、stopTimeout（既定30秒）を過ぎると
// SIGKILL で止められる。処理中のリクエストを切らずに、その時間の内に終わらせる。
// 1. 停止中の印を立てる。/readyz は 503 を返し、以降のレスポンスには Connection: close を付けて keep-alive を畳ませる
// 2. delayMs だけ待つ（ヘルスチェックで振り分けを外すロードバランサ向け。ALB の登録解除を待つ ECS なら 0 でよい）
// 3. 新しい接続の受け付けをやめ、空いている keep-alive 接続から閉じる。処理中のリクエストは終わるまで待つ
// 4. すべての接続が閉じたら onClosed（DB の切断）をして終了コード 0。timeoutMs を過ぎたら 1 で強制終了する

let draining = false

/** 停止処理に入ったか。/readyz と Connection: close の判定に使う */
export function isDraining(): boolean {
  return draining
}

/** テスト用: 停止中の印を戻す */
export function resetDrainingForTest(): void {
  draining = false
}

export interface GracefulShutdownOptions {
  server: Pick<Server, 'close' | 'closeIdleConnections'>
  /** これを過ぎたら強制終了する。ECS の stopTimeout より短くする */
  timeoutMs: number
  /** 受け付けをやめる前に待つ時間（/readyz の 503 をロードバランサに気づかせる） */
  delayMs: number
  /** すべての接続が閉じたあとの後始末（DB の切断） */
  onClosed: () => Promise<void>
  exit: (code: number) => void
  log: {
    info: (msg: string) => void
    warn: (obj: { err: unknown }, msg: string) => void
    error: (msg: string) => void
  }
  /** 処理が終わって空いた keep-alive 接続を閉じる間隔 */
  idleSweepMs?: number
}

export function createGracefulShutdown(options: GracefulShutdownOptions): (signal: string) => void {
  const { server, timeoutMs, delayMs, onClosed, exit, log, idleSweepMs = 500 } = options
  let started = false

  return (signal: string) => {
    if (started) return
    started = true
    draining = true
    log.info(`${signal} received. Starting graceful shutdown...`)

    // unref() しておかないとこのタイマー自体がイベントループを生かし続け、閉じ切ったあとも終わらない（C-7）
    const forceExit = setTimeout(() => {
      log.error('Could not close connections in time, forcefully shutting down')
      exit(1)
    }, timeoutMs)
    forceExit.unref()

    const stopAccepting = () => {
      // 処理中のリクエストは切らない（closeAllConnections は使わない — #139）。
      // 空いている keep-alive 接続は、残っていると close のコールバックが呼ばれないので、定期的に閉じる
      const sweep = setInterval(() => server.closeIdleConnections(), idleSweepMs)
      sweep.unref()
      server.close(async () => {
        clearInterval(sweep)
        log.info('HTTP server closed')
        try {
          await onClosed()
        } catch (error) {
          log.warn({ err: error }, '停止時の後始末に失敗しました')
        }
        clearTimeout(forceExit)
        exit(0)
      })
      server.closeIdleConnections()
    }

    if (delayMs > 0) {
      setTimeout(stopAccepting, delayMs).unref()
    } else {
      stopAccepting()
    }
  }
}
