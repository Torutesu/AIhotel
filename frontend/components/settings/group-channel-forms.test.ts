import { describe, expect, it } from "vitest"

import { toGroupInput, type GroupFormState } from "./group-booking-section"
import { toChannelInput } from "./sales-channel-section"

const group = (over: Partial<GroupFormState> = {}): GroupFormState => ({
  code: " G1 ",
  name: "〇〇高校",
  groupType: "修学旅行",
  agent: "",
  stayStartDate: "2027-05-10",
  stayEndDate: "2027-05-12",
  rooms: "20",
  certainty: "80",
  washRate: "12.5",
  notes: "",
  status: "confirmed",
  ...over,
})

describe("toGroupInput", () => {
  it("確度・wash 率は % で受けて、wash 率は 0〜1 にする。空欄は null", () => {
    expect(toGroupInput(group()).input).toMatchObject({ code: "G1", rooms: 20, certainty: 80, washRate: 0.125, agent: null })
    expect(toGroupInput(group({ washRate: "", certainty: "" })).input).toMatchObject({ washRate: null, certainty: null })
  })

  it("入力の誤りはメッセージを返す", () => {
    expect(toGroupInput(group({ name: " " })).error).toBe("団体名を入力してください")
    expect(toGroupInput(group({ stayEndDate: "2027-05-01" })).error).toBe("チェックアウト日は到着日より後にしてください")
    expect(toGroupInput(group({ stayEndDate: "2027-05-10" })).error).toBe("チェックアウト日は到着日より後にしてください")
    expect(toGroupInput(group({ rooms: "1.5" })).error).toBe("室数は0以上の整数で入力してください")
    expect(toGroupInput(group({ washRate: "120" })).error).toBe("wash 率は0〜100%で入力してください")
  })
})

describe("toChannelInput", () => {
  it("手数料率は % で受けて 0〜1 にする。区分の空欄は null", () => {
    expect(toChannelInput({ code: "RAKUTEN", name: "楽天トラベル", category: "", commissionRate: "10" }).input).toEqual({
      code: "RAKUTEN",
      name: "楽天トラベル",
      category: null,
      commissionRate: 0.1,
    })
    expect(toChannelInput({ code: "A", name: "A", category: "OTA", commissionRate: "-1" }).error).toBe("手数料率は0〜100%で入力してください")
    expect(toChannelInput({ code: "", name: "A", category: "", commissionRate: "" }).error).toBe("予約データのチャネルの値を入力してください")
  })
})
