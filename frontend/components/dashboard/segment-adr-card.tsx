import type { DashboardKpi } from "@/lib/api/types"

type Data = NonNullable<DashboardKpi["segmentAdr"]>
const yen = (n: number | null) => n == null ? "—" : "¥" + n.toLocaleString("ja-JP")

export function SegmentAdrCard({ data }: { data: Data }) {
  return (
    <section aria-label="予約区分別ADR" className="rounded-xl border bg-card p-4 sm:p-6">
      <h3 className="font-medium">予約区分別ADR</h3>
      <p className="mt-1 text-xs text-muted-foreground">ALL（全体）・個人・団体の対象月の宿泊分。構成比は室料のある全室泊に占める割合です。</p>
      <dl className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {([["トータルADR", data.total], ["個人ADR", data.individual], ["団体ADR", data.group]] as const).map(([name, value]) => (
          <div key={name} className="flex flex-wrap items-baseline justify-between gap-1 rounded-lg bg-muted/40 p-3 sm:block">
            <dt className="text-sm text-muted-foreground">{name}</dt>
            <dd className="font-semibold tabular-nums sm:my-1 sm:text-2xl">{yen(value.adr)}</dd>
            <dd className="text-xs text-muted-foreground">{value.roomNights.toLocaleString("ja-JP")}室泊
              {data.total.roomNights > 0 && <span>（{(100 * value.roomNights / data.total.roomNights).toFixed(1)}%）</span>}
            </dd>
            <dd className="w-full text-xs tabular-nums text-muted-foreground">室料売上 {yen(value.roomRevenue ?? null)}</dd>
          </div>
        ))}
      </dl>
      {data.groupTypes.length > 0 && (
        <details className="border-t pt-3 text-sm">
          <summary className="cursor-pointer">団体種別の内訳（{data.groupTypes.length}種）</summary>
          {data.groupTypes.map((g) => (
            <div key={JSON.stringify(g.groupType)} className="mt-2 grid grid-cols-[1fr_auto_auto] gap-4 tabular-nums">
              <span className="break-all">{g.groupType ?? "種別未設定"}</span>
              <span>{g.roomNights.toLocaleString("ja-JP")}室泊</span><span>室料売上 {yen(g.roomRevenue ?? null)} ／ ADR {yen(g.adr)}</span>
            </div>
          ))}
        </details>
      )}
      <div className="space-y-1 text-xs text-muted-foreground">
        {!data.total.roomNights && <p>室料を含む予約明細がありません。</p>}
        {data.unknownRoomNights > 0 && <p>区分未確認の{data.unknownRoomNights}室泊はトータルADRのみに含めています。</p>}
        {data.unpricedRoomNights > 0 && <p>室料未登録の{data.unpricedRoomNights}室泊は計算対象外です。</p>}
      </div>
    </section>
  )
}
