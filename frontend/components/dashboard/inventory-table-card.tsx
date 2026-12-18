"use client";

// 在庫表（日別・タイプ別残室推移 — U-15 で dashboard-tab.tsx から分割。2026-10 の画面修正 DB02 で作り直し）。
// 選んだ日から14日を列に、部屋タイプ別の残室と比較時点からの増減、故障部屋、個人・団体の予約室数・団体のwash想定、
// 残室想定（販売可能室数 = 残室＋wash想定）を並べる（PDF a02・xlsx DB02）。表示する日は選んで移動できる。
// 団体の取り扱いが多い施設向けに、団体をセグメント別（一般団体・募集・修学旅行・スポーツ団体）にも表示できる。
// 数値は予約明細（予約日・取消日つき）から作る（GET /dashboard/inventory）。比較時点の残室も予約日・取消日から作り直す。
// 団体の種別は予約明細の団体種別（ホテルごとに自由）。wash 率は団体の登録の率、無ければ同じ種別の過去の取消の率。
// ダッシュボードの「ここから下は指定した月」（PDF a01）に置くため、対象年月を変えると表示を始める日がその月に移る。

import { Fragment, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/components/auth-provider";
import { ErrorState } from "@/components/error-state";
import { useApiQuery } from "@/hooks/use-api-query";
import { useWeekend } from "@/hooks/use-weekend";
import {
  api,
  type InventoryDayRow,
  type InventoryGroupFigures,
} from "@/lib/api";
import { DAY_NAMES, parseDateStr, startOfTodayJst, toDateStr, todayJstStr } from "@/lib/date";
import { cn } from "@/lib/utils";

const SNAPSHOT_OPTIONS = [
  { value: "1", label: "前日時点" },
  { value: "7", label: "1週間前時点" },
  { value: "30", label: "1か月前時点" },
];

export const INVENTORY_DAYS = 14;

/** 列の見出し（"12/10"）。日付は yyyy-MM-dd */
const dayLabel = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

function DiffCell({ value, strong }: { value: number; strong?: boolean }) {
  return (
    <td
      className={cn(
        "border-l px-1.5 py-1 text-right tabular-nums",
        strong && "font-semibold",
        value < 0
          ? "text-[color:var(--positive)]"
          : value > 0
            ? "text-[color:var(--negative)]"
            : "text-muted-foreground",
      )}
    >
      {value === 0 ? "±0" : value > 0 ? `+${value}` : value}
    </td>
  );
}

function NumberCell({
  value,
  strong,
  muted,
}: {
  value: number;
  strong?: boolean;
  muted?: boolean;
}) {
  return (
    <td
      className={cn(
        "border-l px-1.5 py-1 text-right tabular-nums",
        strong && "font-semibold",
        muted && value === 0 && "text-muted-foreground",
      )}
    >
      {value}
    </td>
  );
}

/** 対象年月で表示を始める日（純関数）: 今月なら今日、それ以外の月は1日 */
export function inventoryStartFor(
  year: number,
  month: number,
  today: Date = startOfTodayJst(),
): string {
  if (today.getFullYear() === year && today.getMonth() + 1 === month)
    return toDateStr(today);
  return toDateStr(new Date(year, month - 1, 1));
}

interface InventoryTableCardProps {
  /** ダッシュボードの対象年月。変えると表示を始める日がその月に移る */
  year: number;
  month: number;
}

export function InventoryTableCard({ year, month }: InventoryTableCardProps) {
  const { hotelId } = useAuth();
  const { isWeekendDow } = useWeekend();
  const [snapshotPeriod, setSnapshotPeriod] = useState("7");
  const [bySegment, setBySegment] = useState(false);
  // 表示を始める日（"yyyy-MM-dd"）。既定は対象年月（今月なら今日）。前後の14日へ移動できる
  const [startDate, setStartDate] = useState(() =>
    inventoryStartFor(year, month),
  );
  // 対象年月が変わったら、その月から表示し直す（描画中に状態を合わせる React の定石）
  const [syncedPeriod, setSyncedPeriod] = useState(`${year}-${month}`);
  if (syncedPeriod !== `${year}-${month}`) {
    setSyncedPeriod(`${year}-${month}`);
    setStartDate(inventoryStartFor(year, month));
  }
  const start = parseDateStr(startDate);
  const shift = (days: number) =>
    setStartDate(
      toDateStr(
        new Date(start.getFullYear(), start.getMonth(), start.getDate() + days),
      ),
    );

  const query = useApiQuery(
    hotelId
      ? () =>
          api.inventory(
            hotelId,
            startDate,
            INVENTORY_DAYS,
            Number(snapshotPeriod),
          )
      : null,
    [hotelId, startDate, snapshotPeriod],
    "在庫表の取得に失敗しました",
  );
  const data = query.data;
  const days: InventoryDayRow[] = data?.rows ?? [];
  const roomTypes = data?.roomTypes ?? [];
  const groupTypes = data?.groupTypes ?? [];
  const hasUnassigned = days.some((d) => d.unassignedBooked > 0);
  const snapshotLabel =
    SNAPSHOT_OPTIONS.find((o) => o.value === snapshotPeriod)?.label ?? "";

  const groupRows = (
    label: string,
    pick: (d: InventoryDayRow) => InventoryGroupFigures,
    note?: string,
    strong?: boolean,
  ) => (
    <>
      <tr className="border-b border-dashed">
        <th
          rowSpan={3}
          scope="rowgroup"
          className="whitespace-nowrap border-r px-2 py-1 text-left align-top font-medium"
        >
          {label}
          {note && (
            <span className="block text-[10px] font-normal text-muted-foreground">
              ＜{note}＞
            </span>
          )}
        </th>
        <th
          scope="row"
          className="whitespace-nowrap px-2 py-1 text-left font-normal text-muted-foreground"
        >
          予約室数
        </th>
        {days.map((d) => (
          <NumberCell
            key={d.date}
            value={pick(d).booked}
            muted
            strong={strong}
          />
        ))}
      </tr>
      <tr className="border-b border-dashed">
        <th
          scope="row"
          className="whitespace-nowrap px-2 py-1 text-left font-normal text-muted-foreground"
        >
          wash想定
        </th>
        {days.map((d) => (
          <NumberCell key={d.date} value={pick(d).wash} muted strong={strong} />
        ))}
      </tr>
      <tr className="border-b">
        <th
          scope="row"
          className="whitespace-nowrap px-2 py-1 text-left font-normal text-muted-foreground"
        >
          想定室数
        </th>
        {days.map((d) => (
          <NumberCell key={d.date} value={pick(d).expected} muted strong />
        ))}
      </tr>
    </>
  );

  return (
    <Card>
      <CardHeader className="min-w-0 pb-1">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base font-medium">
              在庫表（{INVENTORY_DAYS}日間・タイプ別残室）
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              日々の予約情報から残室数を記録し、比較時点からの増減を表示します（PMSでは過去時点の残室を確認できないため本システムで記録）。
              団体は予約室数から取消見込み（wash）を引いた想定室数で見て、wash分は販売可能室数に戻します。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Label
                htmlFor="inventory-start"
                className="w-full whitespace-nowrap text-xs sm:w-auto"
              >
                対象日
              </Label>
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                aria-label="前の14日"
                onClick={() => shift(-INVENTORY_DAYS)}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </Button>
              <Input
                id="inventory-start"
                type="date"
                className="h-8 w-36 text-xs"
                value={startDate}
                onChange={(e) => e.target.value && setStartDate(e.target.value)}
              />
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                aria-label="次の14日"
                onClick={() => shift(INVENTORY_DAYS)}
              >
                <ChevronRight className="h-4 w-4" aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => setStartDate(todayJstStr())}
              >
                今日
              </Button>
            </div>
            <div className="flex items-center gap-1.5">
              <Switch
                id="inventory-segment"
                checked={bySegment}
                onCheckedChange={setBySegment}
              />
              <Label
                htmlFor="inventory-segment"
                className="min-h-11 cursor-pointer whitespace-nowrap text-xs sm:min-h-0"
              >
                団体をセグメント別に表示
              </Label>
            </div>
            <div className="flex items-center gap-1.5">
              <Label
                htmlFor="inventory-snapshot"
                className="whitespace-nowrap text-xs"
              >
                比較時点
              </Label>
              <Select value={snapshotPeriod} onValueChange={setSnapshotPeriod}>
                <SelectTrigger
                  id="inventory-snapshot"
                  className="h-8 w-36 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SNAPSHOT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pt-2">
        {query.error ? (
          <ErrorState
            message={query.error}
            onRetry={() => void query.reload()}
          />
        ) : !data ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            読み込み中…
          </p>
        ) : (
          <>
            {!data.hasReservations && (
              <p
                role="status"
                className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground"
              >
                予約明細がまだ取り込まれていません。予約データ（OTB）を予約明細の形式で取り込むと、残室と増減が表示されます（設定
                → データ取り込み）。
              </p>
            )}
            {roomTypes.length === 0 && data.hasReservations && (
              <p
                role="status"
                className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground"
              >
                部屋タイプが登録されていないため、タイプ別の残室は出せません（合計のみ）。設定
                → 部屋タイプで登録できます。
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] border-collapse text-xs">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="whitespace-nowrap border-r px-2 py-1.5 text-left font-medium">
                      タイプ名／室数
                    </th>
                    <th className="px-2 py-1.5 text-left font-medium">日付</th>
                    {days.map((d) => (
                      <th
                        key={d.date}
                        className="border-l px-1.5 py-1.5 text-center font-medium tabular-nums"
                      >
                        {dayLabel(d.date)}
                      </th>
                    ))}
                  </tr>
                  <tr className="border-b bg-muted/30">
                    <th className="border-r" />
                    <th className="px-2 py-1 text-left font-normal text-muted-foreground">
                      曜日
                    </th>
                    {days.map((d) => (
                      <th
                        key={d.date}
                        className={cn(
                          "border-l px-1.5 py-1 text-center font-normal",
                          isWeekendDow(d.dow)
                            ? "font-medium text-primary"
                            : "text-muted-foreground",
                        )}
                      >
                        {DAY_NAMES[d.dow]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {roomTypes.map((t, ti) => (
                    <Fragment key={t.id}>
                      <tr className="border-b border-dashed">
                        <th
                          rowSpan={2}
                          scope="rowgroup"
                          className="whitespace-nowrap border-r px-2 py-1 text-left align-top font-medium"
                        >
                          <span title={t.name}>{t.code}</span>
                          <span className="ml-1 font-normal text-muted-foreground">
                            {t.count}室
                          </span>
                        </th>
                        <th
                          scope="row"
                          className="px-2 py-1 text-left font-normal text-muted-foreground"
                        >
                          残室
                        </th>
                        {days.map((d) => (
                          <NumberCell
                            key={d.date}
                            value={d.types[ti].remaining}
                          />
                        ))}
                      </tr>
                      <tr className="border-b">
                        <th
                          scope="row"
                          className="px-2 py-1 text-left font-normal text-muted-foreground"
                        >
                          増減
                        </th>
                        {days.map((d) => (
                          <DiffCell key={d.date} value={d.types[ti].diff} />
                        ))}
                      </tr>
                    </Fragment>
                  ))}
                  {hasUnassigned && (
                    <tr className="border-b">
                      <th
                        scope="row"
                        className="whitespace-nowrap border-r px-2 py-1 text-left font-medium"
                      >
                        タイプ未指定
                      </th>
                      <th
                        scope="row"
                        className="px-2 py-1 text-left font-normal text-muted-foreground"
                      >
                        予約室数
                      </th>
                      {days.map((d) => (
                        <NumberCell
                          key={d.date}
                          value={d.unassignedBooked}
                          muted
                        />
                      ))}
                    </tr>
                  )}
                  <tr className="border-b">
                    <th
                      scope="row"
                      className="whitespace-nowrap border-r px-2 py-1 text-left font-medium"
                    >
                      故障部屋
                    </th>
                    <th
                      scope="row"
                      className="px-2 py-1 text-left font-normal text-muted-foreground"
                    >
                      室数
                    </th>
                    {days.map((d) => (
                      <NumberCell
                        key={d.date}
                        value={d.totalOutOfOrder}
                        muted
                      />
                    ))}
                  </tr>
                  <tr className="border-b border-dashed bg-muted/20">
                    <th
                      rowSpan={2}
                      scope="rowgroup"
                      className="whitespace-nowrap border-r px-2 py-1 text-left align-top font-semibold"
                    >
                      合計
                      <span className="ml-1 font-normal text-muted-foreground">
                        {data.totalRooms}室
                      </span>
                    </th>
                    <th
                      scope="row"
                      className="px-2 py-1 text-left font-normal text-muted-foreground"
                    >
                      残室
                    </th>
                    {days.map((d) => (
                      <NumberCell
                        key={d.date}
                        value={d.totalRemaining}
                        strong
                      />
                    ))}
                  </tr>
                  <tr className="border-b-2 bg-muted/20">
                    <th
                      scope="row"
                      className="px-2 py-1 text-left font-normal text-muted-foreground"
                    >
                      増減
                    </th>
                    {days.map((d) => (
                      <DiffCell key={d.date} value={d.totalDiff} strong />
                    ))}
                  </tr>

                  <tr>
                    <td
                      colSpan={days.length + 2}
                      className="px-2 pb-1 pt-3 text-[11px] font-medium text-muted-foreground"
                    >
                      予約の内訳（個人・団体）
                    </td>
                  </tr>
                  <tr className="border-b">
                    <th
                      scope="row"
                      className="whitespace-nowrap border-r px-2 py-1 text-left font-medium"
                    >
                      個人
                    </th>
                    <th
                      scope="row"
                      className="px-2 py-1 text-left font-normal text-muted-foreground"
                    >
                      予約室数
                    </th>
                    {days.map((d) => (
                      <NumberCell key={d.date} value={d.individualBooked} />
                    ))}
                  </tr>
                  {days.some((d) => d.unknownBooked) && (
                    <tr className="border-b">
                      <th scope="row" colSpan={2} className="px-2 py-1 text-left font-normal text-muted-foreground">区分未確認</th>
                      {days.map((d) => <NumberCell key={d.date} value={d.unknownBooked ?? 0} />)}
                    </tr>
                  )}
                  <tr>
                    <td
                      colSpan={days.length + 2}
                      className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground"
                    >
                      内 団体分{bySegment ? "（セグメント別）" : ""}
                    </td>
                  </tr>
                  {bySegment ? (
                    <>
                      {groupTypes.map((key) => (
                        <Fragment key={key}>
                          {groupRows(
                            key,
                            (d) =>
                              d.segments[key] ?? {
                                booked: 0,
                                wash: 0,
                                expected: 0,
                              },
                            data.washRates[key] != null
                              ? `過去の wash 率 ${Math.round(data.washRates[key] * 100)}%`
                              : undefined,
                          )}
                        </Fragment>
                      ))}
                      {groupRows("合計", (d) => d.group, undefined, true)}
                    </>
                  ) : (
                    groupRows("団体予約室数", (d) => d.group)
                  )}
                  <tr className="border-t-2 bg-primary/5">
                    <th
                      colSpan={2}
                      scope="row"
                      className="whitespace-nowrap px-2 py-1.5 text-left font-semibold"
                    >
                      残室想定（販売可能室数）
                      <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                        （残室＋wash想定）
                      </span>
                    </th>
                    {days.map((d) => (
                      <NumberCell key={d.date} value={d.sellable} strong />
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground">
              ※ 増減は{snapshotLabel}
              からの残室数の増減です（マイナス＝予約が進んで残室が減少）。故障部屋は販売できないため残室に含めません。
              団体の取り扱いが多い施設は「団体をセグメント別に表示」で団体種別ごとの内訳を確認できます。
              wash想定は団体の登録の wash
              率、無ければ同じ団体種別の過去1年の取消・ノーショーの率（到着30日前の時点の室数に対して）で見込みます
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
