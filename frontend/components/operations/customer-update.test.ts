import { describe, expect, it } from "vitest";
import type { OperationsCustomer } from "@/lib/operations-types";
import { customerUpdatePayload } from "./customer-update";

const customer: OperationsCustomer = {
  id: "c1",
  name: "顧客",
  hotelName: "ホテル",
  email: "c@example.test",
  note: "before",
  agencyId: "agency-a",
  createdAt: "2026-01-01T00:00:00.000Z",
  contractStatus: "TRIAL",
  trialIds: ["t1"],
};

describe("customerUpdatePayload", () => {
  it("sends only fields changed in the form so concurrent edits survive", () => {
    expect(
      customerUpdatePayload(
        { ...customer, note: "after" },
        customer,
        "電話で案内",
      ),
    ).toEqual({ note: "after", activity: "電話で案内" });
  });

  it("omits unchanged trial links and sends explicitly changed links", () => {
    expect(customerUpdatePayload({ ...customer }, customer, "")).toEqual({ activity: "" });
    expect(
      customerUpdatePayload(
        { ...customer, trialIds: ["t1", "t2"] },
        customer,
        "",
        new Set(["t1", "t2"]),
      ),
    ).toEqual({ trialIds: ["t1", "t2"], activity: "" });
  });

  it("sends all fields for a new customer", () => {
    const input = { name: "新規", hotelName: "", email: "", note: "", agencyId: null };
    expect(customerUpdatePayload(input, null, "")).toEqual({ ...input, activity: "" });
  });
});
