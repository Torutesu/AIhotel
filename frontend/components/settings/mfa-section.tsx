"use client"

// 多要素認証（TOTP — クラウドチェック 21-3・23-2）。どのロールでも自分のアカウントに設定できる。
//
// 設定の流れ: 「設定を始める」→ 認証アプリ（Google Authenticator・Microsoft Authenticator など）で QR コードを読む
// → パスワードと表示された6桁のコードを入れて有効にする → 回復コードを10個、この1回だけ見せる。
// 有効にするときも無効にするときもパスワードを再確認する。端末をなくして回復コードも無いときは、管理者が外す。

import { useEffect, useState, type FormEvent } from "react"
import { Loader2, ShieldCheck } from "lucide-react"
import QRCode from "qrcode"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PasswordInput } from "@/components/ui/password-input"
import { Skeleton } from "@/components/ui/skeleton"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ErrorState } from "@/components/error-state"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type MfaSetup, type MfaStatus } from "@/lib/api"

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiClientError ? err.message : fallback
}

/** 回復コードの一覧（閉じると再表示できないので、まとめてコピーできるようにする） */
function RecoveryCodesDialog({ codes, onClose }: { codes: string[] | null; onClose: () => void }) {
  return (
    <Dialog open={codes !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>回復コードを控えてください</DialogTitle>
          <DialogDescription>
            認証アプリの端末をなくしたときに、確認コードの代わりに使えます。1つのコードは1回だけ使えます。
            この画面を閉じると再表示できません。パスワードとは別の安全な場所に保管してください。
          </DialogDescription>
        </DialogHeader>
        {codes && (
          <>
            <ul aria-label="回復コード" className="grid grid-cols-2 gap-2 rounded-md border bg-muted p-3 font-mono text-sm">
              {codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(codes.join("\n"))
                    .then(() => toast.success("コピーしました"))
                    .catch(() => toast.error("コピーできませんでした。手動で控えてください"))
                }}
              >
                まとめてコピー
              </Button>
              <Button size="sm" onClick={onClose}>
                控えました
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** 設定の途中（QR コードとコードの入力） */
function SetupPanel({ setup, onEnabled, onCancel }: { setup: MfaSetup; onEnabled: (codes: string[]) => void; onCancel: () => void }) {
  const [qr, setQr] = useState<string | null>(null)
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 192 })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(null))
    return () => {
      alive = false
    }
  }, [setup.otpauthUri])

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      const { recoveryCodes } = await api.enableMfa(password, code.trim())
      onEnabled(recoveryCodes)
    } catch (err) {
      setError(errorMessage(err, "有効にできませんでした"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="space-y-3 rounded-md border p-4" onSubmit={submit}>
      <p className="text-sm">1. 認証アプリで次の QR コードを読み取ってください。</p>
      {qr ? (
        // data URL の画像なので next/image は使わない
        // eslint-disable-next-line @next/next/no-img-element
        <img src={qr} alt="認証アプリに読ませる QR コード" width={192} height={192} className="rounded border bg-white" />
      ) : (
        <Skeleton className="h-48 w-48" />
      )}
      <p className="text-xs text-muted-foreground">
        読み取れないときは、アプリで「セットアップキーを入力」を選び、次の鍵を入れてください（時間ベース）。
      </p>
      <code aria-label="セットアップキー" className="block break-all rounded-md border bg-muted px-3 py-2 font-mono text-sm tracking-wider">
        {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
      </code>
      <div className="space-y-2">
        <Label htmlFor="mfa-setup-password">2. パスワード</Label>
        <PasswordInput
          id="mfa-setup-password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="mfa-setup-code">3. アプリに表示された6桁のコード</Label>
        <Input
          id="mfa-setup-code"
          className="w-40 font-mono tracking-widest"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          有効にする
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          やめる
        </Button>
      </div>
    </form>
  )
}

/** コード（とパスワード）を入れて操作するダイアログ（無効化・回復コードの作り直し） */
function CodeDialog({
  open,
  onOpenChange,
  title,
  description,
  withPassword,
  confirmLabel,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  withPassword: boolean
  confirmLabel: string
  onSubmit: (values: { password: string; code: string }) => Promise<void>
}) {
  const [password, setPassword] = useState("")
  const [code, setCode] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setPassword("")
      setCode("")
      setError(null)
    }
  }, [open])

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onSubmit({ password, code: code.trim() })
    } catch (err) {
      setError(errorMessage(err, "操作に失敗しました"))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          {withPassword && (
            <div className="space-y-2">
              <Label htmlFor="mfa-dialog-password">パスワード</Label>
              <PasswordInput
                id="mfa-dialog-password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="mfa-dialog-code">確認コードか回復コード</Label>
            <Input
              id="mfa-dialog-code"
              className="font-mono tracking-widest"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
              キャンセル
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {confirmLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function MfaSection() {
  const { data: status, loading, error, reload } = useApiQuery<MfaStatus>(
    () => api.mfaStatus(),
    [],
    "多要素認証の状態を取得できませんでした",
  )
  const [setup, setSetup] = useState<MfaSetup | null>(null)
  const [starting, setStarting] = useState(false)
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  const [dialog, setDialog] = useState<"disable" | "regenerate" | null>(null)

  const start = async () => {
    setStarting(true)
    try {
      setSetup(await api.startMfaSetup())
    } catch (err) {
      toast.error(errorMessage(err, "設定を始められませんでした"))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 text-sm font-medium">
        <ShieldCheck className="h-4 w-4" aria-hidden />
        多要素認証
      </p>
      <p className="text-xs text-muted-foreground">
        ログインのときに、パスワードに加えてスマートフォンの認証アプリに出る6桁のコードを求めます。パスワードが漏れても、端末が無ければログインできません。
      </p>
      {loading ? (
        <Skeleton className="h-9 w-48" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !status ? null : !status.available ? (
        <p className="text-sm text-muted-foreground">この環境では多要素認証を使えません（サーバーの設定が必要です）。</p>
      ) : status.enabled ? (
        <div className="space-y-2">
          <p className="text-sm">
            <span className="rounded-full border border-positive/40 bg-positive/10 px-2 py-0.5 text-xs font-medium text-positive">有効</span>
            <span className="ml-2 text-muted-foreground">
              回復コードの残り {status.recoveryCodesRemaining} 個
              {status.recoveryCodesRemaining <= 3 && "（少なくなっています。作り直してください）"}
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setDialog("regenerate")}>
              回復コードを作り直す
            </Button>
            <Button variant="outline" size="sm" onClick={() => setDialog("disable")}>
              無効にする
            </Button>
          </div>
        </div>
      ) : setup ? (
        <SetupPanel
          setup={setup}
          onCancel={() => setSetup(null)}
          onEnabled={(codes) => {
            setSetup(null)
            setRecoveryCodes(codes)
            toast.success("多要素認証を有効にしました")
            void reload()
          }}
        />
      ) : (
        <Button variant="outline" size="sm" onClick={() => void start()} disabled={starting}>
          {starting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          設定を始める
        </Button>
      )}

      <RecoveryCodesDialog codes={recoveryCodes} onClose={() => setRecoveryCodes(null)} />
      <CodeDialog
        open={dialog === "disable"}
        onOpenChange={(open) => !open && setDialog(null)}
        title="多要素認証を無効にしますか？"
        description="パスワードと、認証アプリのコード（か回復コード）を入力してください。無効にすると、パスワードだけでログインできるようになります。"
        withPassword
        confirmLabel="無効にする"
        onSubmit={async ({ password, code }) => {
          await api.disableMfa(password, code)
          setDialog(null)
          toast.success("多要素認証を無効にしました")
          void reload()
        }}
      />
      <CodeDialog
        open={dialog === "regenerate"}
        onOpenChange={(open) => !open && setDialog(null)}
        title="回復コードを作り直しますか？"
        description="認証アプリのコード（か回復コード）を入力してください。今までの回復コードは使えなくなります。"
        withPassword={false}
        confirmLabel="作り直す"
        onSubmit={async ({ code }) => {
          const { recoveryCodes: codes } = await api.regenerateRecoveryCodes(code)
          setDialog(null)
          setRecoveryCodes(codes)
          void reload()
        }}
      />
    </div>
  )
}
