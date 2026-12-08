"use client"

import { BrandLockup } from "@/components/brand-lockup"
import Link from "next/link"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "@shared/validation"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { PasswordInput } from "@/components/ui/password-input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { demoShared } from "@/lib/api/demo-shared"
import { ApiClientError } from "@/lib/api"

export function OperatorSetupForm() {
  const initialized = useRef(false)
  const [invite, setInvite] = useState<{ id: string; token: string } | null>(null)
  const [password, setPassword] = useState("")
  const [confirmation, setConfirmation] = useState("")
  const [email, setEmail] = useState<string | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    const [id, token, extra] = window.location.hash.slice(1).split(".")
    if (/^[a-f0-9]{64}$/.test(id ?? "") && /^[a-f0-9]{64}$/.test(token ?? "") && !extra) setInvite({ id, token })
    else setError("専用の招待リンクから開いてください。再読み込みした場合は招待リンクを開き直してください")
    // 招待トークンをURLや履歴に残さず、この画面のメモリだけに保持する
    window.history.replaceState(null, "", window.location.pathname)
  }, [])
  // HTMLだけが先に表示された間の入力を、初期化後の空stateで消さない。
  // 入力と表示切替は招待の読み込み完了後に有効化する。
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!invite || busy) return
    if (password !== confirmation) { setError("確認用のパスワードが一致しません"); return }
    setBusy(true); setError("")
    try {
      const result = await demoShared.activateOperator({ ...invite, password })
      setEmail(result.email); setPassword(""); setConfirmation(""); setInvite(null)
    } catch (err) { setError(err instanceof ApiClientError ? err.message : "設定に失敗しました。もう一度お試しください") }
    finally { setBusy(false) }
  }
  return <main className="flex min-h-dvh items-center justify-center bg-background p-4">
    <Card className="w-full max-w-md rounded-2xl py-8 shadow-sm">
      <CardHeader>
        <BrandLockup className="mb-5" />
        <CardTitle className="text-xl">運営アカウントの設定</CardTitle>
        <CardDescription>招待または再設定リンクの対象アカウントにパスワードを設定します。再設定が完了すると、このアカウントの以前のパスワードとログイン状態は無効になります。他のアカウントは変更されません。</CardDescription>
      </CardHeader>
      <CardContent>
        {email ? <div className="space-y-4"><p>設定が完了しました。ログインID：{email}</p><Button asChild><Link href="/">ログイン画面へ</Link></Button></div> :
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="operator-new-password">新しいパスワード</Label><PasswordInput id="operator-new-password" visibilityLabel="新しいパスワード" disabled={!invite || busy} autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} required value={password} onChange={event => setPassword(event.target.value)} /></div>
            <p className="text-sm text-muted-foreground">{PASSWORD_MIN_LENGTH}文字以上で英大文字・英小文字・数字を含めてください。</p>
            <div className="space-y-2"><Label htmlFor="operator-confirm-password">パスワード（確認）</Label><PasswordInput id="operator-confirm-password" visibilityLabel="確認用パスワード" disabled={!invite || busy} autoComplete="new-password" required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></div>
            {error && <div><p role="alert" className="text-sm text-destructive">{error}</p><Link className="underline" href="/">設定済みの方はログイン画面へ</Link></div>}
            <Button type="submit" disabled={!invite || busy} className="w-full">{busy ? "設定中…" : "設定して有効にする"}</Button>
          </form>}
      </CardContent>
    </Card>
  </main>
}
