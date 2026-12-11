"use client";
import { useState } from "react";
import { toast } from "sonner";
import type { AgencyAccount, OperationsCustomer } from "@/lib/operations-types";
import { demoShared } from "@/lib/api/demo-shared";
import { useApiQuery } from "@/hooks/use-api-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ErrorState } from "@/components/error-state";

import { CustomerDetail } from "./operations/customer-detail";
import { customerUpdatePayload } from "./operations/customer-update";

const selectClass =
  "min-h-11 w-full rounded-md border bg-background px-3 text-sm";
export function AgencySelect({
  accounts,
  value,
  onChange,
  label = "担当代理店",
}: {
  accounts: AgencyAccount[];
  value: string | null;
  onChange: (id: string | null) => void;
  label?: string;
}) {
  return (
    <label className="grid gap-2 text-sm">
      {label}
      <select
        aria-label={label}
        className={selectClass}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">全体管理者のみ（未割り当て）</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id} disabled={!a.active}>
            {a.name}
            {!a.active ? "（停止中）" : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
export function OperationsAgencies() {
  const state = useApiQuery(
    demoShared.agencies,
    [],
    "代理店を取得できませんでした",
  );
  const [open, setOpen] = useState(false),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{
    account: AgencyAccount;
    password: string;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    account: AgencyAccount;
    reset: boolean;
  } | null>(null);
  const action = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
      state.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between gap-3">
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
          代理店ごとに専用ログインを発行します。自社の担当顧客・トライアルのみ表示されます。停止・パスワード再発行でログイン済みの端末も無効になります。
        </p>
        <Button
          onClick={() => {
            setName("");
            setEmail("");
            setOpen(true);
          }}
        >
          代理店を登録
        </Button>
      </div>
      {state.error ? (
        <ErrorState message={state.error} onRetry={state.reload} />
      ) : state.loading ? (
        <p role="status">読み込んでいます…</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {state.data?.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center justify-between gap-4 p-5"
            >
              <div className="min-w-0">
                <p className="font-medium break-words">
                  {a.name}{" "}
                  <span className="text-xs text-muted-foreground">
                    {a.active ? "利用可能" : "停止中"}
                  </span>
                </p>
                <p className="mt-2 break-all text-sm text-muted-foreground">
                  {a.email}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => setConfirm({ account: a, reset: true })}
                >
                  パスワード再発行
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setConfirm({ account: a, reset: false })}
                >
                  {a.active ? "停止" : "再開"}
                </Button>
              </div>
            </li>
          ))}
          {!state.data?.length && (
            <li className="p-8 text-sm text-muted-foreground">
              代理店はまだ登録されていません。
            </li>
          )}
        </ul>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>代理店アカウントを登録</DialogTitle>
            <DialogDescription>
              担当顧客は登録後に割り当てます。既存顧客は自動では公開されません。
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                setIssued(await demoShared.createAgency({ name, email }));
                setOpen(false);
              });
            }}
          >
            <label className="grid gap-2 text-sm">
              代理店名
              <Input
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="grid gap-2 text-sm">
              ログイン用メールアドレス
              <Input
                required
                type="email"
                maxLength={200}
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <Button disabled={busy} type="submit">
              {busy ? "登録中…" : "登録してログイン情報を表示"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!confirm}
        onOpenChange={(v) => {
          if (!v) setConfirm(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm?.account.name}の
              {confirm?.reset
                ? "パスワードを再発行"
                : confirm?.account.active
                  ? "利用を停止"
                  : "利用を再開"}
            </DialogTitle>
            <DialogDescription>
              現在のログインは無効になります。担当顧客の割り当てやデータは保持されます。
            </DialogDescription>
          </DialogHeader>
          <Button
            disabled={busy}
            onClick={() =>
              void action(async () => {
                if (!confirm) return;
                const result = await demoShared.updateAgency(
                  confirm.account.id,
                  confirm.reset
                    ? { resetPassword: true }
                    : { active: !confirm.account.active },
                );
                if (result.password)
                  setIssued({
                    account: result.account,
                    password: result.password,
                  });
                setConfirm(null);
              })
            }
          >
            実行する
          </Button>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!issued}
        onOpenChange={(v) => {
          if (!v) setIssued(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>代理店のログイン情報</DialogTitle>
            <DialogDescription>
              パスワードはこの画面で一度だけ表示します。安全な方法で担当者に渡してください。
            </DialogDescription>
          </DialogHeader>
          {issued && (
            <div className="space-y-4 text-sm">
              <p className="break-all">
                ログインURL：
                {typeof window !== "undefined"
                  ? `${window.location.origin}/operations`
                  : ""}
              </p>
              <p className="break-all">メール：{issued.account.email}</p>
              <p className="break-all select-all">
                パスワード：{issued.password}
              </p>
              <Button onClick={() => setIssued(null)}>控えて閉じる</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
export function OperationsCustomers({ platform }: { platform: boolean }) {
  const state = useApiQuery(
    demoShared.customers,
    [],
    "顧客を取得できませんでした",
  );
  const agencies = useApiQuery(
    () => (platform ? demoShared.agencies() : Promise.resolve([])),
    [platform],
    "代理店を取得できませんでした",
  );
  const [query, setQuery] = useState(""),
    [editing, setEditing] = useState<Partial<OperationsCustomer> | null>(null),
    [busy, setBusy] = useState(false);
  const trials = useApiQuery(
    demoShared.trials,
    [],
    "トライアルを取得できませんでした",
  );
  const [detailId, setDetailId] = useState<string | null>(null);
  const [activity, setActivity] = useState("");
  const rows = (state.data ?? []).filter((c) =>
    `${c.name} ${c.hotelName} ${c.email}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between gap-3">
        <Input
          className="sm:max-w-sm"
          placeholder="顧客名・ホテル名・メールで検索"
          aria-label="顧客を検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button
          onClick={() => {
            setActivity("");
            setEditing({
              name: "",
              hotelName: "",
              email: "",
              note: "",
              agencyId: null,
            });
          }}
        >
          顧客を登録
        </Button>
      </div>
      <p className="text-xs leading-6 text-muted-foreground">
        顧客詳細で契約状況・関連トライアル・対応履歴を確認できます。契約状況は手動管理です。ホテルの業務データやログインは自動作成されません。
      </p>
      {state.error ? (
        <ErrorState message={state.error} onRetry={state.reload} />
      ) : state.loading ? (
        <p role="status">読み込んでいます…</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {rows.map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-4 p-5">
              <div className="min-w-0 space-y-2">
                <p className="font-medium break-words">{c.name}</p>
                <p className="text-sm break-words">
                  {c.hotelName || "ホテル名未登録"}
                </p>
                <p className="text-sm break-all text-muted-foreground">
                  {c.email}
                </p>
                {platform && (
                  <p className="text-xs text-muted-foreground">
                    担当：
                    {c.agencyId
                      ? (agencies.data?.find((a) => a.id === c.agencyId)
                          ?.name ?? "代理店")
                      : "全体管理者のみ"}
                  </p>
                )}
                {c.note && (
                  <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {c.note}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setDetailId(c.id)}>
                  顧客詳細
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setActivity("");
                    setEditing(c);
                  }}
                >
                  編集{platform ? "・担当変更" : ""}
                </Button>
              </div>
            </li>
          ))}
          {!rows.length && (
            <li className="p-8 text-sm text-muted-foreground">
              表示できる顧客はありません。
            </li>
          )}
        </ul>
      )}
      {detailId && (
        <CustomerDetail id={detailId} onClose={() => setDetailId(null)} />
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(v) => {
          if (!v) setEditing(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>顧客{editing?.id ? "を編集" : "を登録"}</DialogTitle>
            <DialogDescription>
              {platform
                ? "割り当てた代理店に、この顧客の連絡先・メモが公開されます。"
                : "自社の担当顧客として保存します。"}
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <form
              className="space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  const selectableTrialIds = trials.data
                    ? new Set(
                        trials.data
                          .filter(
                            (t) =>
                              !platform ||
                              (t.agencyId ?? null) ===
                                (editing.agencyId ?? null),
                          )
                          .map((t) => t.id),
                      )
                    : undefined;
                  const original = editing.id
                    ? (state.data?.find((c) => c.id === editing.id) ?? null)
                    : null;
                  await demoShared.saveCustomer(
                    customerUpdatePayload(
                      editing,
                      original,
                      activity,
                      selectableTrialIds,
                    ),
                    editing.id,
                  );
                  setActivity("");
                  setEditing(null);
                  state.reload();
                } catch (err) {
                  toast.error(
                    err instanceof Error ? err.message : "保存に失敗しました",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {(["name", "hotelName", "email", "note"] as const).map(
                (key, i) => (
                  <label key={key} className="grid gap-2 text-sm">
                    {["顧客名", "ホテル名", "連絡先メール", "共有メモ"][i]}
                    <Input
                      required={key === "name"}
                      type={key === "email" ? "email" : "text"}
                      maxLength={
                        key === "note" ? 2000 : key === "name" ? 100 : 200
                      }
                      value={editing[key] ?? ""}
                      onChange={(e) =>
                        setEditing({ ...editing, [key]: e.target.value })
                      }
                    />
                  </label>
                ),
              )}
              <label className="grid gap-2 text-sm">
                契約状況
                <select
                  aria-label="契約状況"
                  className={selectClass}
                  value={editing.contractStatus ?? "UNCONFIRMED"}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      contractStatus: e.target
                        .value as OperationsCustomer["contractStatus"],
                    })
                  }
                >
                  {Object.entries({
                    UNCONFIRMED: "未確認",
                    TRIAL: "トライアル中",
                    ACTIVE: "契約中",
                    ENDED: "終了",
                  }).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="space-y-2">
                <legend className="text-sm">
                  関連トライアル（同じ担当代理店のみ）
                </legend>
                <p className="text-xs text-muted-foreground">
                  担当を変更すると関連付けは解除されます。
                </p>
                {trials.error ? (
                  <ErrorState message={trials.error} onRetry={trials.reload} />
                ) : (
                  trials.data
                    ?.filter(
                      (t) =>
                        !platform ||
                        (t.agencyId ?? null) === (editing.agencyId ?? null),
                    )
                    .map((t) => (
                      <label
                        key={t.id}
                        className="flex min-h-11 items-center gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={editing.trialIds?.includes(t.id) ?? false}
                          onChange={(e) =>
                            setEditing({
                              ...editing,
                              trialIds: e.target.checked
                                ? [...(editing.trialIds ?? []), t.id]
                                : (editing.trialIds ?? []).filter(
                                    (id) => id !== t.id,
                                  ),
                            })
                          }
                        />
                        {t.name}
                      </label>
                    ))
                )}
              </fieldset>
              <label className="grid gap-2 text-sm">
                対応履歴を追加
                <Input
                  maxLength={2000}
                  value={activity}
                  onChange={(e) => setActivity(e.target.value)}
                  placeholder="例：初回操作の案内を実施"
                />
              </label>
              {platform && (
                <AgencySelect
                  accounts={agencies.data ?? []}
                  value={editing.agencyId ?? null}
                  onChange={(agencyId) =>
                    setEditing({ ...editing, agencyId, trialIds: [] })
                  }
                />
              )}
              <Button disabled={busy} type="submit">
                {busy ? "保存中…" : "保存する"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
