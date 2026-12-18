"use client"

// ホテル情報設定（U-11 / U-15 / F-SET-01）
// 総客室数・メール・電話番号の検証を zod + react-hook-form でインライン表示する。
// 週末定義は Hotel.weekendDays としてここでのみ編集し、保存後は AuthProvider に反映する。

import { useEffect, useState } from "react"
import { useForm } from "react-hook-form"
import { Loader2, Save } from "lucide-react"
import { toast } from "sonner"
import { z } from "zod"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { FormFieldError } from "@/components/form-field-error"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type Hotel } from "@/lib/api"
import { DAY_NAMES, DEFAULT_WEEKEND_DAYS, parseWeekendDays } from "@/lib/date"
import { ifFieldsValid, zodResolver } from "@/lib/zod-resolver"
import { hasValidMunicipalityCheckDigit } from "@shared/validation"
import {
  canManage as canManageRole,
  HOTEL_TYPE_LABELS,
  REVENUE_BASIS_LABELS,
  ROLE_LABELS,
  type HotelType,
  type RevenueBasis,
} from "@shared/types"
import { PREFECTURES } from "@/lib/prefectures"

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"

/** 電話番号（日本の固定・携帯を想定した緩めの検証。数字・ハイフン・括弧・+ のみ） */
const PHONE_PATTERN = /^[0-9+\-()\s]{10,20}$/

const hotelFormSchema = z.object({
  name: z.string().trim().min(1, "ホテル名を入力してください").max(200, "ホテル名は200文字以内で入力してください"),
  address: z.string().trim().max(300, "住所は300文字以内で入力してください"),
  totalRooms: z
    .number({ error: "総客室数は数値で入力してください" })
    .int("総客室数は整数で入力してください")
    .min(1, "総客室数は1以上で入力してください")
    .max(100000, "総客室数が大きすぎます"),
  email: z
    .string()
    .trim()
    .max(200)
    .refine((v) => v === "" || z.string().email().safeParse(v).success, {
      message: "メールアドレスの形式が正しくありません",
    }),
  phone: z
    .string()
    .trim()
    .refine((v) => v === "" || PHONE_PATTERN.test(v), {
      message: "電話番号は数字とハイフンで入力してください（例: 03-1234-5678）",
    }),
  // ホテルタイプとマーケット（#13）。空文字は未設定
  hotelType: z.string(),
  prefectureCode: z.string(),
  municipalityCode: z
    .string()
    .trim()
    .refine((v) => v === "" || /^(0[1-9]|[1-3][0-9]|4[0-7])\d{4}$/.test(v), {
      message: "市区町村コードは全国地方公共団体コードの6桁で入力してください",
    })
    .refine((v) => v === "" || !/^(0[1-9]|[1-3][0-9]|4[0-7])\d{4}$/.test(v) || hasValidMunicipalityCheckDigit(v), {
      message: "市区町村コードの検査数字が正しくありません",
    }),
  marketArea: z.string().trim().max(100, "観光エリアは100文字以内で入力してください"),
  // 販売開始: 宿泊日の何日前（2026-10 PDF b04）。空文字は未設定
  saleOpenDaysBefore: z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 540), {
      message: "販売開始は 1〜540 の整数（宿泊日の何日前）で入力してください",
    }),
  // 開業日（D-13）。空文字は未設定。開業1年未満のホテルの初期設定の基準と需要予測に使う
  openedOn: z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(v).getTime())), {
      message: "開業日は YYYY-MM-DD 形式で入力してください",
    }),
  // 年度の起算月・客室売上の定義・COMP の扱い（はいむるぶし導入計画 P1-12・P1-2、A-01）
  scRateGroupCode: z.string().trim().max(100),
  fiscalYearStartMonth: z.string(),
  revenueBasis: z.string(),
  compCountsAsSold: z.boolean(),
  // 気象庁の府県予報区のコード（D-13）。空文字なら都道府県から自動で決める
  weatherAreaCode: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d{6}$/.test(v), { message: "予報区コードは6桁の数字で入力してください" }),
}).refine((v) => !v.municipalityCode || !v.prefectureCode || v.municipalityCode.startsWith(v.prefectureCode), {
  ...ifFieldsValid,
  message: "市区町村コードの先頭2桁が都道府県と一致しません",
  path: ["municipalityCode"],
})

type HotelFormValues = z.infer<typeof hotelFormSchema>

/** 開業日（D-13）は DB の Date 列なので、API からは "YYYY-MM-DDT00:00:00.000Z" の文字列で届く */
function toDateInput(value: Date | string | null | undefined): string {
  if (!value) return ""
  return (typeof value === "string" ? value : value.toISOString()).slice(0, 10)
}

function toFormValues(hotel: Hotel): HotelFormValues {
  return {
    name: hotel.name,
    address: hotel.address ?? "",
    totalRooms: hotel.totalRooms,
    email: hotel.email ?? "",
    phone: hotel.phone ?? "",
    hotelType: hotel.hotelType ?? "",
    prefectureCode: hotel.prefectureCode ?? "",
    municipalityCode: hotel.municipalityCode ?? "",
    marketArea: hotel.marketArea ?? "",
    saleOpenDaysBefore: hotel.saleOpenDaysBefore == null ? "" : String(hotel.saleOpenDaysBefore),
    openedOn: toDateInput(hotel.openedOn),
    weatherAreaCode: hotel.weatherAreaCode ?? "",
    scRateGroupCode: hotel.scRateGroupCode ?? "",
    fiscalYearStartMonth: String(hotel.fiscalYearStartMonth ?? 4),
    revenueBasis: hotel.revenueBasis ?? "ROOM_GROSS",
    compCountsAsSold: hotel.compCountsAsSold ?? true,
  }
}

export function HotelSettingsCard() {
  const { hotelId, user, setHotel: setAuthHotel } = useAuth()
  const canManage = canManageRole(user?.role)

  const [saving, setSaving] = useState(false)
  const [weekendDays, setWeekendDays] = useState<number[]>(DEFAULT_WEEKEND_DAYS)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<HotelFormValues>({
    resolver: zodResolver(hotelFormSchema),
    defaultValues: {
      name: "",
      address: "",
      totalRooms: 1,
      email: "",
      phone: "",
      hotelType: "",
      prefectureCode: "",
      municipalityCode: "",
      marketArea: "",
      saleOpenDaysBefore: "",
      openedOn: "",
      weatherAreaCode: "",
      scRateGroupCode: "",
      fiscalYearStartMonth: "4",
      revenueBasis: "ROOM_GROSS",
      compCountsAsSold: true,
    },
    mode: "onBlur",
  })

  // ホテルを切り替えた直後に前のホテルの情報が遅れて返っても使わない（#91）
  const {
    data: hotel,
    loading,
    error,
    reload: load,
    setData: setHotel,
  } = useApiQuery<Hotel>(
    hotelId
      ? async () => {
          const hotels = await api.hotels()
          const found = hotels.find((h) => h.id === hotelId)
          if (!found) throw new ApiClientError(404, "ホテル情報が見つかりません")
          return found
        }
      : null,
    [hotelId],
    "ホテル情報の取得に失敗しました",
  )

  useEffect(() => {
    if (!hotel) return
    reset(toFormValues(hotel))
    setWeekendDays(parseWeekendDays(hotel.weekendDays))
  }, [hotel, reset])

  const toggleWeekendDay = (day: number, checked: boolean) => {
    setWeekendDays((prev) => {
      if (checked) return prev.includes(day) ? prev : [...prev, day].sort((a, b) => a - b)
      return prev.filter((d) => d !== day)
    })
  }

  const onSubmit = async (values: HotelFormValues) => {
    // 保存先はフォームに読み込んだホテル。選択中のホテルとずれていれば保存しない（#91）
    if (!hotelId || !hotel || hotel.id !== hotelId) return
    if (weekendDays.length === 0) {
      toast.error("週末として扱う曜日を1つ以上選択してください")
      return
    }
    setSaving(true)
    try {
      const updated = await api.updateHotelSettings(hotel.id, {
        name: values.name.trim(),
        address: values.address.trim(),
        email: values.email.trim(),
        phone: values.phone.trim(),
        totalRooms: values.totalRooms,
        weekendDays,
        hotelType: values.hotelType === "" ? null : (values.hotelType as HotelType),
        prefectureCode: values.prefectureCode || null,
        municipalityCode: values.municipalityCode.trim() || null,
        marketArea: values.marketArea.trim() || null,
        saleOpenDaysBefore: values.saleOpenDaysBefore === "" ? null : Number(values.saleOpenDaysBefore),
        openedOn: values.openedOn.trim() || null,
        weatherAreaCode: values.weatherAreaCode.trim() || null,
        scRateGroupCode: values.scRateGroupCode || null,
        fiscalYearStartMonth: Number(values.fiscalYearStartMonth),
        revenueBasis: values.revenueBasis as RevenueBasis,
        compCountsAsSold: values.compCountsAsSold,
      })
      setHotel(updated)
      // 週末定義などは AuthProvider が全画面へ配っているため、保存後に差し替える（U-6）
      setAuthHotel(updated)
      toast.success("ホテル設定を保存しました")
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "ホテル設定の保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  const handleReset = () => {
    if (!hotel) return
    reset(toFormValues(hotel))
    setWeekendDays(parseWeekendDays(hotel.weekendDays))
    toast.success("入力内容を保存済みの値に戻しました")
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>ホテル情報</CardTitle>
            <CardDescription>
              ホテルの基本情報を設定します
              {!canManage && `（変更には${ROLE_LABELS.MANAGER}以上の権限が必要です）`}
            </CardDescription>
          </div>
          {canManage && !loading && !error && (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setResetConfirmOpen(true)}
                disabled={saving || !hotel}
              >
                元に戻す
              </Button>
              <Button
                type="submit"
                form="hotel-settings-form"
                size="sm"
                className="gap-2"
                disabled={saving}
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Save className="h-4 w-4" aria-hidden />
                )}
                保存
              </Button>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : (
          <form id="hotel-settings-form" onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="hotelName">ホテル名</Label>
                <Input
                  id="hotelName"
                  placeholder="ホテル名を入力"
                  disabled={!canManage}
                  aria-invalid={errors.name ? true : undefined}
                  {...register("name")}
                />
                <FormFieldError message={errors.name?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="totalRooms">総客室数</Label>
                <Input
                  id="totalRooms"
                  type="number"
                  min={1}
                  placeholder="200"
                  disabled={!canManage}
                  aria-invalid={errors.totalRooms ? true : undefined}
                  {...register("totalRooms", { valueAsNumber: true })}
                />
                <FormFieldError message={errors.totalRooms?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="saleOpenDaysBefore">販売開始（宿泊日の何日前）</Label>
                <Input
                  id="saleOpenDaysBefore"
                  inputMode="numeric"
                  placeholder="例: 330"
                  disabled={!canManage}
                  aria-invalid={errors.saleOpenDaysBefore ? true : undefined}
                  {...register("saleOpenDaysBefore")}
                />
                <p className="text-xs text-muted-foreground">ホテル単位で固定の日数です。料金カレンダーに月ごとの販売開始日を出します（空欄は未設定）</p>
                <FormFieldError message={errors.saleOpenDaysBefore?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="openedOn">開業日（任意）</Label>
                <Input
                  id="openedOn"
                  type="date"
                  disabled={!canManage}
                  aria-invalid={errors.openedOn ? true : undefined}
                  {...register("openedOn")}
                />
                <p className="text-xs text-muted-foreground">
                  開業1年未満のホテルは、初期設定で求める実績の日数と需要予測を開業からの日数に合わせます（空欄は未設定）
                </p>
                <FormFieldError message={errors.openedOn?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="scRateGroupCode">TLリンカーンの表示対象料金グループ</Label>
                <Input id="scRateGroupCode" disabled={!canManage} {...register("scRateGroupCode")} placeholder="料金変更画面で確認したグループコード" />
                <p className="text-xs text-muted-foreground">このグループで取得した現在ランクを表示します。空欄の場合は表示対象を推測しません。</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="fiscalYearStartMonth">年度の起算月</Label>
                <select id="fiscalYearStartMonth" disabled={!canManage} className={SELECT_CLASS} {...register("fiscalYearStartMonth")}>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <option key={m} value={String(m)}>
                      {m}月
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">ダッシュボードの「年度累計」とレポートの四半期・年次をこの月から数えます{process.env.NEXT_PUBLIC_DEMO_MODE === "true" && "。デモでの設定変更は一時的で、再読み込みすると戻ります"}</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="revenueBasis">客室売上の定義</Label>
                <select id="revenueBasis" disabled={!canManage} className={SELECT_CLASS} {...register("revenueBasis")}>
                  {(Object.keys(REVENUE_BASIS_LABELS) as RevenueBasis[]).map((basis) => (
                    <option key={basis} value={basis}>
                      {REVENUE_BASIS_LABELS[basis]}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">取り込む室料・売上はこの定義でそろえてください。ADR・RevPAR はこの売上で計算します</p>
              </div>
              <div className="flex items-start gap-2 md:col-span-2">
                <input
                  id="compCountsAsSold"
                  type="checkbox"
                  className="mt-1 h-4 w-4"
                  disabled={!canManage}
                  {...register("compCountsAsSold")}
                />
                <div>
                  <Label htmlFor="compCountsAsSold" className="font-normal">
                    COMP（無料提供）を販売室数に含める
                  </Label>
                  <p className="text-xs text-muted-foreground">ハウスユースは常に販売室数に含めません。予約明細の取り込み・分析に効きます</p>
                </div>
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="hotelAddress">住所</Label>
                <Input
                  id="hotelAddress"
                  placeholder="住所を入力"
                  disabled={!canManage}
                  {...register("address")}
                />
                <FormFieldError message={errors.address?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="contactEmail">連絡先メールアドレス</Label>
                <Input
                  id="contactEmail"
                  type="email"
                  placeholder="contact@hotel.example.com"
                  disabled={!canManage}
                  aria-invalid={errors.email ? true : undefined}
                  {...register("email")}
                />
                <FormFieldError message={errors.email?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="contactPhone">連絡先電話番号</Label>
                <Input
                  id="contactPhone"
                  placeholder="03-1234-5678"
                  disabled={!canManage}
                  aria-invalid={errors.phone ? true : undefined}
                  {...register("phone")}
                />
                <FormFieldError message={errors.phone?.message} />
              </div>
            </div>

            <Separator />

            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">ホテルタイプとマーケット</legend>
              <p className="text-sm text-muted-foreground">
                価格戦略の既定値（競合と比べる人数など）と、地域単位のデータの紐づけに使います
              </p>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="hotelType">ホテルタイプ</Label>
                  <select id="hotelType" disabled={!canManage} className={SELECT_CLASS} {...register("hotelType")}>
                    <option value="">未設定</option>
                    {(Object.keys(HOTEL_TYPE_LABELS) as HotelType[]).map((type) => (
                      <option key={type} value={type}>
                        {HOTEL_TYPE_LABELS[type]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="prefectureCode">都道府県</Label>
                  <select id="prefectureCode" disabled={!canManage} className={SELECT_CLASS} {...register("prefectureCode")}>
                    <option value="">未設定</option>
                    {PREFECTURES.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="municipalityCode">市区町村コード（任意）</Label>
                  <Input
                    id="municipalityCode"
                    inputMode="numeric"
                    placeholder="131016"
                    disabled={!canManage}
                    aria-invalid={errors.municipalityCode ? true : undefined}
                    {...register("municipalityCode")}
                  />
                  <p className="text-xs text-muted-foreground">全国地方公共団体コード（6桁）</p>
                  <FormFieldError message={errors.municipalityCode?.message} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="marketArea">観光エリア（任意）</Label>
                  <Input id="marketArea" placeholder="例: 箱根" disabled={!canManage} {...register("marketArea")} />
                  <FormFieldError message={errors.marketArea?.message} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="weatherAreaCode">気象庁の予報区コード（任意）</Label>
                  <Input
                    id="weatherAreaCode"
                    inputMode="numeric"
                    placeholder="例: 130000"
                    disabled={!canManage}
                    aria-invalid={errors.weatherAreaCode ? true : undefined}
                    {...register("weatherAreaCode")}
                  />
                  <p className="text-xs text-muted-foreground">空欄なら都道府県から自動で決めます（府県予報区の6桁のコード）</p>
                  <FormFieldError message={errors.weatherAreaCode?.message} />
                </div>
              </div>
            </fieldset>

            <Separator />

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">週末定義</legend>
              <p className="text-sm text-muted-foreground">
                稼働率・ADR等の集計と画面の強調表示で「週末」として扱う曜日を選択します（デフォルト: 金・土）
              </p>
              <div className="flex flex-wrap gap-4 pt-1">
                {DAY_NAMES.map((label, day) => (
                  <div key={day} className="flex items-center gap-2">
                    <Checkbox
                      id={`weekend-day-${day}`}
                      checked={weekendDays.includes(day)}
                      onCheckedChange={(checked) => toggleWeekendDay(day, checked === true)}
                      disabled={!canManage}
                    />
                    <Label htmlFor={`weekend-day-${day}`} className="font-normal">
                      {label}曜日
                    </Label>
                  </div>
                ))}
              </div>
              {weekendDays.length === 0 && (
                <FormFieldError message="週末として扱う曜日を1つ以上選択してください" />
              )}
            </fieldset>
          </form>
        )}
      </CardContent>

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title="入力内容を元に戻しますか？"
        description="編集中の内容を破棄し、保存済みのホテル設定に戻します。"
        confirmLabel="元に戻す"
        onConfirm={() => {
          setResetConfirmOpen(false)
          handleReset()
        }}
      />
    </Card>
  )
}
