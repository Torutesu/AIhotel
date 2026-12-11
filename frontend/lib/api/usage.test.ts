import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  demo: false,
  rawRequest: vi.fn(),
  usageReport: vi.fn(),
}));

vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  isDemoModeEnabled: () => state.demo,
  rawRequest: state.rawRequest,
}));
vi.mock("./demo-shared", () => ({
  demoShared: { usageReport: state.usageReport },
}));

import { getTrialUsageReport, trackUsage } from "./usage";

describe("trackUsage", () => {
  beforeEach(() => {
    state.demo = false;
    state.rawRequest.mockReset();
    state.usageReport.mockReset();
    vi.unstubAllGlobals();
  });

  it("posts production telemetry to the backend without refreshing auth for analytics", async () => {
    state.rawRequest.mockResolvedValue(null);
    await trackUsage("pricing_saved", "hotel-1");
    expect(state.rawRequest).toHaveBeenCalledWith(
      "/api/v1/usage",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ event: "pricing_saved", hotelId: "hotel-1" }),
        keepalive: true,
      }),
      false,
    );
  });

  it("uses the same-origin demo telemetry route in demo mode", async () => {
    state.demo = true;
    const fetchMock = vi.fn().mockResolvedValue(new Response(null));
    vi.stubGlobal("fetch", fetchMock);
    await trackUsage("view_dashboard", "hotel-1");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/demo/usage",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({ event: "view_dashboard", hotelId: "hotel-1" }),
        keepalive: true,
      }),
    );
    expect(state.rawRequest).not.toHaveBeenCalled();
  });


  it("keeps the operations trial tab on trial analytics outside demo mode", async () => {
    state.demo = false;
    state.usageReport.mockResolvedValue({ source: "trial", accounts: [] });
    await expect(getTrialUsageReport()).resolves.toMatchObject({ source: "trial" });
    expect(state.usageReport).toHaveBeenCalledTimes(1);
    expect(state.rawRequest).not.toHaveBeenCalled();
  });

  it("never surfaces telemetry failures to the hotel workflow", async () => {
    state.rawRequest.mockRejectedValue(new Error("down"));
    await expect(trackUsage("chat_sent", "hotel-1")).resolves.toBeUndefined();
  });
});
