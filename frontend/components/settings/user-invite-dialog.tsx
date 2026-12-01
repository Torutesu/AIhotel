"use client"

// ユーザー招待ダイアログ（X-3 / N-3 / #62）
// POST /auth/register を呼ぶ。zod スキーマは backend の registerSchema と同じ制約にする。
//
// 作成されるユーザーのテナントは常に呼び出し元のテナント。ホテルを指定しない場合も
// 自テナント内の全ホテルを見るユーザーになるだけで、テナントは越えない（#62）。

import { useEffect } from "react"
import { useForm } from "react-hook-form"
import { Loader2, UserPlus } from "lucide-react"
import { z } from "zod"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/ui/password-input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { FormFieldError } from "@/components/form-field-error"
import { zodResolver } from "@/lib/zod-resolver"
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@shared/validation"
import type { Hotel } from "@/lib/api"
import type { UserRole } from "@shared/types"

/** 管理者以上が「ホテル指定なし（テナント内の全ホテルを見るユーザー）」を選ぶときの番兵値 */
export const NO_HOTEL_VALUE = "__none__"

/** backend の passwordSchema と同じ制約（backend/src/lib/validators.ts） */
export const initialPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `パスワードは${PASSWORD_MIN_LENGTH}文字以上で入力してください`)
  .max(PASSWORD_MAX_LENGTH, `パスワードは${PASSWORD_MAX_LENGTH}文字以内で入力してください`)
  .regex(/[A-Z]/, "大文字を含めてください")
  .regex(/[a-z]/, "小文字を含めてください")
  .regex(/[0-9]/, "数字を含めてください")

/** backend の registerSchema と同じ制約（backend/src/lib/validators.ts） */
export const inviteFormSchema = z.object({
  email: z.string().trim().email("有効なメールアドレスを入力してください"),
  name: z
    .string()
    .trim()
    .min(1, "名前を入力してください")
    .max(100, "名前は100文字以内で入力してください"),
  // 空欄なら一時パスワードを発行して招待する（#89）。
  // メール送信が有効なら本人にメールで届き、無効なら作成後に画面で1回だけ表示する
  password: z.union([z.literal(""), initialPasswordSchema]),
  // 運営（PLATFORM_ADMIN）を選べるのは運営だけ。選択肢は roleOptions で絞る（#62）
  role: z.enum(["PLATFORM_ADMIN", "ADMIN", "MANAGER", "OPERATOR"]),
  hotelId: z.string(),
})

export type InviteFormValues = z.infer<typeof inviteFormSchema>

interface UserInviteDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 選択できるロール（MANAGER には管理者を、運営以外には運営を出さない — #62） */
  roleOptions: Array<{ value: UserRole; label: string }>
  /** 選択できるホテル（アクセスできるホテルのみ） */
  hotels: Hotel[]
  /** ホテル指定なし（テナント内の全ホテルを見るユーザー）を選べるか。管理者以上のみ */
  allowNoHotel: boolean
  /** 初期選択のホテルID */
  defaultHotelId: string | null
  saving: boolean
  onSubmit: (values: InviteFormValues) => void
}

export function UserInviteDialog({
  open,
  onOpenChange,
  roleOptions,
  hotels,
  allowNoHotel,
  defaultHotelId,
  saving,
  onSubmit,
}: UserInviteDialogProps) {
  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors },
  } = useForm<InviteFormValues>({
    resolver: zodResolver(inviteFormSchema),
    defaultValues: {
      email: "",
      name: "",
      password: "",
      role: "OPERATOR",
      hotelId: defaultHotelId ?? NO_HOTEL_VALUE,
    },
    mode: "onBlur",
  })

  useEffect(() => {
    if (!open) return
    reset({
      email: "",
      name: "",
      password: "",
      role: "OPERATOR",
      hotelId: defaultHotelId ?? NO_HOTEL_VALUE,
    })
  }, [open, defaultHotelId, reset])

  const role = watch("role")
  const hotelId = watch("hotelId")

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>ユーザーを招待</DialogTitle>
          <DialogDescription>
            指定したメールアドレスでログインできるユーザーを作成します。初期パスワードを空欄にすると一時パスワードを発行し、
            本人は初回ログイン時に新しいパスワードを設定します。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="invite-name">名前</Label>
              <Input
                id="invite-name"
                maxLength={100}
                aria-invalid={errors.name ? true : undefined}
                {...register("name")}
              />
              <FormFieldError message={errors.name?.message} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="invite-email">メールアドレス</Label>
              <Input
                id="invite-email"
                type="email"
                autoComplete="off"
                aria-invalid={errors.email ? true : undefined}
                {...register("email")}
              />
              <FormFieldError message={errors.email?.message} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="invite-password">初期パスワード（任意）</Label>
              <PasswordInput
                id="invite-password"

                autoComplete="new-password"
                aria-invalid={errors.password ? true : undefined}
                {...register("password")}
              />
              <p className="text-xs text-muted-foreground">
                空欄なら一時パスワードを発行します（メール送信が有効な環境では本人にメールで届きます）。
                指定する場合は{PASSWORD_MIN_LENGTH}文字以上で、大文字・小文字・数字をそれぞれ1文字以上含めてください。
              </p>
              <FormFieldError message={errors.password?.message} />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="invite-role">ロール</Label>
                <Select
                  value={role}
                  onValueChange={(v) => setValue("role", v as UserRole, { shouldValidate: true })}
                >
                  <SelectTrigger id="invite-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {roleOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormFieldError message={errors.role?.message} />
              </div>

              <div className="space-y-2">
                <Label htmlFor="invite-hotel">所属ホテル</Label>
                <Select
                  value={hotelId}
                  onValueChange={(v) => setValue("hotelId", v, { shouldValidate: true })}
                >
                  <SelectTrigger id="invite-hotel">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {hotels.map((h) => (
                      <SelectItem key={h.id} value={h.id}>
                        {h.name}
                      </SelectItem>
                    ))}
                    {allowNoHotel && (
                      <SelectItem value={NO_HOTEL_VALUE}>
                        指定なし（テナント内の全ホテル）
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
                <FormFieldError message={errors.hotelId?.message} />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              キャンセル
            </Button>
            <Button type="submit" size="sm" className="gap-2" disabled={saving}>
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <UserPlus className="h-4 w-4" aria-hidden />
              )}
              招待する
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
