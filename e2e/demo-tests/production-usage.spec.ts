import { expect, test } from "@playwright/test";

test("production usage: grouped analytics, detail and agency assignment UI", async ({
  page,
}) => {
  await page.goto("/operations?section=usage");
  await page
    .getByLabel("メールアドレス", { exact: true })
    .fill("owner@example.test");
  await page
    .getByLabel("パスワード", { exact: true })
    .fill("local-e2e-owner-pass");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "活用状況", exact: true }),
  ).toBeVisible();

  const agencyResponse = await page.request.post(
    "/api/demo/operations/agencies",
    { data: { name: "本番集計の代理店", email: "production-usage@example.test" } },
  );
  expect(agencyResponse.status()).toBe(201);
  const agency = (await agencyResponse.json()).data.account;

  const now = Date.now();
  const day = (n: number) =>
    new Date(now - n * 86400000 + 9 * 3600000).toISOString().slice(0, 10);
  const at = (n: number) => new Date(now - n * 86400000).toISOString();
  const report = {
    source: "customer",
    generatedAt: new Date(now).toISOString(),
    startedAt: at(40),
    accounts: [
      {
        id: "hotel-a:user-a",
        userId: "user-a",
        userName: "利用者A",
        userRole: "MANAGER",
        email: "user-a@example.test",
        tenantId: "tenant-a",
        tenantName: "本番顧客A",
        hotelId: "hotel-a",
        hotelName: "本番ホテルA",
        agencyId: "agency-a",
        agencyName: "代理店A",
        name: "利用者A / 本番ホテルA",
        createdAt: at(50),
        lastLoginAt: at(1),
        status: "ACTIVE",
        days: [
          {
            day: day(1),
            counts: { view_dashboard: 4, view_pricing: 2, pricing_saved: 1, chat_completed: 1 },
            lastAt: at(1),
            lastByEvent: { view_dashboard: at(1), pricing_saved: at(1), chat_completed: at(1) },
          },
          {
            day: day(2),
            counts: { view_dashboard: 2, report_exported: 1 },
            lastAt: at(2),
            lastByEvent: { view_dashboard: at(2), report_exported: at(2) },
          },
        ],
      },
      {
        id: "hotel-a:user-b",
        userId: "user-b",
        userName: "利用者B",
        userRole: "OPERATOR",
        email: "user-b@example.test",
        tenantId: "tenant-a",
        tenantName: "本番顧客A",
        hotelId: "hotel-a",
        hotelName: "本番ホテルA",
        agencyId: "agency-a",
        agencyName: "代理店A",
        name: "利用者B / 本番ホテルA",
        createdAt: at(50),
        lastLoginAt: null,
        status: "ACTIVE",
        days: [],
      },
      {
        id: "hotel-b:user-c",
        userId: "user-c",
        userName: "利用者C",
        userRole: "ADMIN",
        email: "user-c@example.test",
        tenantId: "tenant-b",
        tenantName: "本番顧客B",
        hotelId: "hotel-b",
        hotelName: "本番ホテルB",
        agencyId: null,
        agencyName: "未割り当て",
        name: "利用者C / 本番ホテルB",
        createdAt: at(50),
        lastLoginAt: at(3),
        status: "ACTIVE",
        days: [
          {
            day: day(3),
            counts: { view_reports: 3, chat_failed: 1 },
            lastAt: at(3),
            lastByEvent: { view_reports: at(3), chat_failed: at(3) },
          },
        ],
      },
    ],
  };
  let assignment: unknown;
  await page.route("**/api/demo/production-usage**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const fulfill = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({ success: true, data }),
      });
    if (request.method() === "PUT") {
      assignment = request.postDataJSON();
      return fulfill({ tenantId: "tenant-a", agencyId: agency.id });
    }
    if (url.searchParams.get("view") === "tenants") {
      return fulfill([
        { id: "tenant-a", name: "本番顧客A", isActive: true, agencyId: null },
        { id: "tenant-b", name: "本番顧客B", isActive: true, agencyId: null },
      ]);
    }
    return fulfill(report);
  });

  await page.getByRole("button", { name: "本番顧客", exact: true }).click();
  await expect(page.getByText("本番の契約顧客全体")).toBeVisible();
  await expect(page.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /本番顧客A/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /本番顧客B/ })).toBeVisible();
  await page.getByRole("textbox").fill("user-a@example.test");
  await expect(page.getByRole("button", { name: /本番顧客A/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /本番顧客B/ })).toHaveCount(0);
  await page.getByRole("textbox").fill("");
  await expect(page.getByRole("button", { name: /本番顧客B/ })).toBeVisible();

  await page.getByLabel("本番の集計単位").selectOption("user");
  await expect(page.getByRole("button", { name: /利用者A/ })).toBeVisible();
  await page.getByLabel("本番の集計単位").selectOption("agency");
  await expect(page.getByRole("button", { name: /代理店A/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /未割り当て/ })).toBeVisible();
  await page.getByLabel("本番の集計単位").selectOption("customer");
  await page.getByRole("button", { name: /本番顧客A/ }).click();
  const detail = page.getByRole("dialog");
  await expect(
    detail.getByRole("heading", { name: "この顧客の利用傾向" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);

  await page.getByRole("button", { name: "本番顧客の担当を設定" }).click();
  const assignmentDialog = page.getByRole("dialog");
  await expect(
    assignmentDialog.getByText("ホテルの業務データへのアクセス権限は付与しません"),
  ).toBeVisible();
  await assignmentDialog
    .getByLabel("本番顧客Aの担当代理店")
    .selectOption(agency.id);
  await assignmentDialog.getByRole("button", { name: "担当変更を確定" }).click();
  await expect.poll(() => assignment).toEqual({
    tenantId: "tenant-a",
    agencyId: agency.id,
  });
  await assignmentDialog.screenshot({
    path: "test-results/production-usage-assignment.png",
  });
  await assignmentDialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: "test-results/production-usage-desktop.png",
    fullPage: false,
  });
});
