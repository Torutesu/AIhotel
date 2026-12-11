import type { HotelDto as Hotel, UserRole } from "@shared/types"

export const MOCK_HOTEL_ID = "demo-hotel-001"
export const MOCK_TENANT_ID = "mock-tenant"

export const MOCK_ACCOUNTS: Record<string, { name: string; role: UserRole }> = {
  "admin@demo-hotel.example.com": { name: "管理者", role: "ADMIN" },
  "manager@demo-hotel.example.com": { name: "レベニューマネージャー", role: "MANAGER" },
  "operator@demo-hotel.example.com": { name: "フロント担当", role: "OPERATOR" },
}

export const MOCK_HOTEL: Hotel = {
  id: MOCK_HOTEL_ID,
  tenantId: MOCK_TENANT_ID,
  name: "デモホテル東京",
  address: "東京都千代田区丸の内1-1-1",
  phone: "03-1234-5678",
  email: "info@demo-hotel.example.com",
  fiscalYearStartMonth: 4,
  totalRooms: 200,
  weekendDays: [5, 6],
  hotelType: "FULL_SERVICE",
  prefectureCode: "13",
  municipalityCode: "131016",
  marketArea: "丸の内",
  saleOpenDaysBefore: 330,
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
}
