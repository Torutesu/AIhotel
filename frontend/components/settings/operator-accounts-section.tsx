"use client"
import { useCallback, useEffect, useState, type FormEvent } from "react"
import { demoShared, type OperatorSummary } from "@/lib/api/demo-shared"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

export function OperatorAccountsSection() {
  const [rows, setRows] = useState<OperatorSummary[]>([])
  const [email, setEmail] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [link, setLink] = useState<{email: string; url: string; expiresAt: string | null} | null>(null)
  const [confirm, setConfirm] = useState<{email: string; action: "reset" | "disable" | "enable"} | null>(null)
  const load = useCallback(async () => { setRows(await demoShared.operators()) }, [])
  useEffect(() => { void load().catch(() => setError("運営アカウントを取得できません。一覧を更新してください")) }, [load])
  async function act(address: string, action: "invite" | "reset" | "disable" | "enable") {
    if (busy) return
    setBusy(true); setError(""); setCopied(false)
    try {
      const result = await demoShared.manageOperator(address, action)
      setConfirm(null)
      if (result.url) setLink({ ...result, url: result.url })
      setEmail("")
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : "操作できませんでした") }
    finally { setBusy(false) }
  }
  function invite(e: FormEvent) { e.preventDefault(); void act(email, "invite") }
  return <Card>
    <CardHeader><CardTitle>運営アカウント</CardTitle><CardDescription>担当者ごとに追加できます。登録用リンクは1時間・1回限りです。パスワードは本人が設定します。</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <form onSubmit={invite} className="flex flex-wrap items-end gap-2"><div className="min-w-0 flex-1 space-y-2"><Label htmlFor="operator-email">追加する方のメールアドレス</Label><Input id="operator-email" type="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)} /></div><Button disabled={busy} type="submit">招待リンクを発行</Button></form>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button variant="outline" disabled={busy} onClick={()=>{setError(""); void load().catch(()=>setError("一覧を更新できませんでした"))}}>一覧を更新</Button>
      <ul className="space-y-3">{rows.map(row=><li key={row.email} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"><div className="min-w-0"><p className="break-all">{row.email}{row.self ? "（利用中）" : ""}</p><p className="text-sm text-muted-foreground">{row.primary ? "既存の主要アカウント（維持）" : !row.configured ? "設定待ち" : row.active ? "利用中" : "停止中"}</p></div>{!row.primary && row.configured && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || !row.active} onClick={()=>setConfirm({email:row.email,action:"reset"})}>再設定リンク</Button><Button variant="outline" disabled={busy || row.self} onClick={()=>setConfirm({email:row.email,action:row.active ? "disable" : "enable"})}>{row.active ? "停止" : "再開"}</Button></div>}</li>)}</ul>
      <Dialog open={!!confirm} onOpenChange={open=>{if(!open&&!busy)setConfirm(null)}}><DialogContent><DialogHeader><DialogTitle>{confirm?.action === "reset" ? "再設定リンクを発行しますか？" : confirm?.action === "disable" ? "このアカウントを停止しますか？" : "利用を再開しますか？"}</DialogTitle><DialogDescription>{confirm?.email}：{confirm?.action === "reset" ? "リンクを発行しただけでは現在のパスワードは変わりません。本人が設定を完了すると以前のパスワードとログイン状態が無効になります。" : "対象アカウントのログイン状態が無効になります。他のアカウントは変更されません。"}</DialogDescription></DialogHeader><Button disabled={busy} onClick={()=>confirm&&void act(confirm.email,confirm.action)}>実行する</Button></DialogContent></Dialog>
      <Dialog open={!!link} onOpenChange={open=>{if(!open)setLink(null)}}><DialogContent><DialogHeader><DialogTitle>本人に渡す設定リンク</DialogTitle><DialogDescription>{link?.email} の専用リンクです。有効期限：{link?.expiresAt ? new Date(link.expiresAt).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}) : ""}（日本時間）。本人に安全な方法で渡してください。この画面を閉じると再表示できません。</DialogDescription></DialogHeader><p className="break-all rounded border p-3 text-sm">{link?.url}</p><Button onClick={async()=>{try{await navigator.clipboard.writeText(link!.url);setCopied(true)}catch{setError("コピーできません。リンクを選択してコピーしてください")}}}>{copied ? "コピーしました" : "リンクをコピー"}</Button><p className="text-sm text-muted-foreground">リンクを再発行すると前のリンクは無効になります。</p></DialogContent></Dialog>
    </CardContent>
  </Card>
}
