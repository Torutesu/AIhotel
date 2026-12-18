"use client"
import { useState } from "react"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api } from "@/lib/api"
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ErrorState } from "@/components/error-state"
import type { BookingBalance, BookingComparison } from "@shared/pricing/reservation-comparison"
import { KPI_EMPTY } from "@shared/pricing"

export function BookingComparisonSection({year,month}:{year:number;month:number}) {
 const {hotelId}=useAuth()
 const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10)
 const oldest=new Date(Date.parse(today)-365*86400000).toISOString().slice(0,10)
 const [date,setDate]=useState(()=>new Date(Date.parse(today)-30*86400000).toISOString().slice(0,10))
 const valid=/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=oldest&&date<=today
 const {data,loading,error,reload}=useApiQuery<BookingComparison>(hotelId&&valid?()=>api.bookingComparison(hotelId,year,month,date):null,[hotelId,year,month,date,valid],"予約比較を取得できませんでした")
 const columns: Array<[keyof BookingBalance,string,string]>=[['revenue','予約室料売上','円'],['roomNights','予約室数（延べ）','室泊'],['adr','予約ADR','円'],['occupancy','予約稼働率','%'],['revPar','予約RevPAR','円'],['guests','予約人数（延べ）','人泊']]
 // 表示ルール A-01: 稼働率は小数1桁の%（増減も同じ桁）、円・室泊・人泊は整数
 const format=(v:number|null,key:string,unit:string)=>v==null?'未取得':key==='occupancy'?`${(v*100).toFixed(1)}${unit}`:`${Math.round(v).toLocaleString()}${unit}`
 const ready=data?.hotelId===hotelId&&data.year===year&&data.month===month&&data.baseDate===date
 return <Card><CardHeader><CardTitle>過去の予約日との比較</CardTitle><p className="text-sm text-muted-foreground">宿泊対象：{year}年{month}月。同じ宿泊月の予約残高を、比較日と現在で見比べます。</p></CardHeader><CardContent className="space-y-4">
 <div className="flex flex-wrap items-center gap-3"><Label htmlFor="booking-base-date">比較日（365日前まで）</Label><Input id="booking-base-date" type="date" value={date} min={oldest} max={today} onChange={e=>setDate(e.target.value)} className="w-44"/><span className="text-sm">→ 現在：{today}</span></div>
 {!valid?<p role="alert">比較日は{oldest}〜{today}で選択してください。</p>:loading?<p role="status">予約履歴を集計中…</p>:error?<ErrorState message={error} onRetry={reload}/>:ready&&data.before&&data.current?<>
 <div className="data-grid-scroll comparison-grid" role="region" aria-label="予約残高の比較表" tabIndex={0}><table><thead><tr><th>指標</th><th>{date}時点</th><th>{today}時点</th><th>増減</th></tr></thead><tbody>{columns.map(([key,label,unit])=>{const b=data.before![key],c=data.current![key],diff=b==null||c==null?null:c-b;return <tr key={key}><th scope="row">{label}</th><td>{format(b,key,unit)}</td><td>{format(c,key,unit)}</td><td>{diff==null?KPI_EMPTY:`${diff>0?'+':''}${format(diff,key,unit)}`}</td></tr>})}</tbody></table></div>
 <p className="text-xs text-muted-foreground">{data.source==='snapshot'?'比較日は、その日に保存した予約明細です。':'取り込み済み予約明細から再集計しています。'} 比較日までの予約を含み、比較日までの取消を除外します。月をまたぐ宿泊は対象月の泊数で按分します。{data.source!=='snapshot'&&'予約の変更前の金額・泊数は、変更履歴がない場合は再現できません。'}未取込の予約は含まれません。</p>
 </>:ready?<p>対象月・比較日をカバーする予約履歴がありません。取得開始前の日や取得に失敗した日の数値は表示しません。</p>:null}
 </CardContent></Card>
}
