"use client"

// ログイン画面（C-6）

import { useSearchParams } from "next/navigation"
import { useState, type FormEvent } from "react"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/ui/password-input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Loader2, AlertCircle } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { ApiClientError, isMfaCodeRequired } from "@/lib/api"
import { BrandLockup } from "@/components/brand-lockup"

export function LoginForm({ audience = "hotel" }: { audience?: "hotel" | "operations" }) {
  const { login, sessionNotice } = useAuth()
  const params = useSearchParams()
  const personalTrial = audience !== "operations" && process.env.NEXT_PUBLIC_DEMO_MODE === "true" && params.has("trial")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 多要素認証（21-3・23-2）: パスワードが正しく、コードが要る人だけ2段階目に進む
  const [mfaStep, setMfaStep] = useState(false)
  const [mfaCode, setMfaCode] = useState("")

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await login(email, password, mfaStep ? mfaCode.trim() : undefined)
    } catch (err) {
      if (!mfaStep && isMfaCodeRequired(err)) {
        // 1段階目でコードを求められた: エラーではなく入力欄を出す
        setMfaStep(true)
        return
      }
      if (mfaStep) setMfaCode("")
      setError(
        err instanceof ApiClientError ? err.message : "ログインに失敗しました。もう一度お試しください。"
      )
    } finally {
      setSubmitting(false)
    }
  }

  const backToPassword = () => {
    setMfaStep(false)
    setMfaCode("")
    setPassword("")
    setError(null)
  }

  return (
    <div
      className="flex min-h-dvh items-center justify-center bg-background px-5 py-10"
      data-demo-mode={process.env.NEXT_PUBLIC_DEMO_MODE === "true" ? "demo-mode-enabled" : undefined}
    >
      <Card className="w-full max-w-[420px] gap-6 rounded-2xl py-8 shadow-sm sm:py-10">
        <CardHeader className="px-6 sm:px-8">
          <BrandLockup size="large" className="mb-6" />
          <h1 className="text-xl font-semibold tracking-tight">ログイン</h1>
          <CardDescription>{audience === "operations" ? "全体管理者または代理店のアカウントでログインしてください。ホテル向けアカウントでは利用できません。" : personalTrial ? "トライアル専用のログイン画面です。受け取ったパスワードを入力してください" : "ホテル収益管理システムにログインしてください"}</CardDescription>
        </CardHeader>
        <CardContent className="px-6 sm:px-8">
          {sessionNotice && <p role="status" className="mb-4 text-sm text-muted-foreground">{sessionNotice}</p>}
          <form className="space-y-5" onSubmit={handleSubmit}>
            {mfaStep ? (
              <div className="space-y-2">
                <Label htmlFor="login-mfa-code">確認コード</Label>
                <Input
                  id="login-mfa-code"
                  className="h-11 bg-background/40 font-mono tracking-widest"
                  autoComplete="one-time-code"
                  inputMode="text"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  placeholder="123456"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  required
                />
                <p className="text-xs text-muted-foreground">
                  認証アプリに表示されている6桁のコードを入力してください。端末が手元に無いときは回復コード（xxxx-xxxx）も使えます。
                </p>
              </div>
            ) : (
              <>
            {!personalTrial && <div className="space-y-2">
              <Label htmlFor="login-email">メールアドレス</Label>
              <Input
                id="login-email"
                className="h-11 bg-background/40"
                autoCapitalize="none"
                spellCheck={false}
                type="email"
                autoComplete="email"
                placeholder="メールアドレスを入力"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>}
            <div className="space-y-2">
              <Label htmlFor="login-password">パスワード</Label>
              <PasswordInput
                id="login-password"
                className="h-11 bg-background/40"
                autoComplete="current-password"
                placeholder="パスワードを入力"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
              </>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span role="alert">{error}</span>
              </div>
            )}

            <Button type="submit" className="mt-2 h-11 w-full" disabled={submitting}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {mfaStep ? "確認してログイン" : "ログイン"}
            </Button>
            {mfaStep && (
              <Button type="button" variant="ghost" className="w-full" onClick={backToPassword}>
                別のアカウントでログインする
              </Button>
            )}
          </form>


        </CardContent>
      </Card>
    </div>
  )
}
