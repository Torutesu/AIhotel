/*
  Warnings:

  - You are about to drop the column `createdAt` on the `Reservation` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "RevenueBasis" AS ENUM ('ROOM_NET', 'ROOM_GROSS', 'ROOM_MEAL_NET', 'ROOM_MEAL_GROSS');

-- CreateEnum
CREATE TYPE "ReservationSegment" AS ENUM ('INDIVIDUAL', 'GROUP');

-- CreateEnum
CREATE TYPE "ReservationUsage" AS ENUM ('SALE', 'COMP', 'HOUSE_USE');

-- CreateEnum
CREATE TYPE "RoomClosureKind" AS ENUM ('OUT_OF_ORDER', 'RENOVATION', 'CLOSED');

-- AlterTable
-- fiscalYearStartMonth は main の 20261203033244_hotel_fiscal_start_month が先に足す（同じ列。二重に足さない）
ALTER TABLE "Hotel" ADD COLUMN     "compCountsAsSold" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "revenueBasis" "RevenueBasis" NOT NULL DEFAULT 'ROOM_GROSS';

-- AlterTable
ALTER TABLE "Reservation" DROP COLUMN "createdAt",
ADD COLUMN     "groupCode" TEXT,
ADD COLUMN     "groupType" TEXT,
ADD COLUMN     "market" TEXT,
ADD COLUMN     "noShow" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "roomTypeCode" TEXT,
ADD COLUMN     "roomTypeId" TEXT,
ADD COLUMN     "segment" "ReservationSegment" NOT NULL DEFAULT 'INDIVIDUAL',
ADD COLUMN     "source" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "usage" "ReservationUsage" NOT NULL DEFAULT 'SALE';

-- CreateTable
CREATE TABLE "RoomClosure" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "roomTypeId" TEXT,
    "kind" "RoomClosureKind" NOT NULL DEFAULT 'OUT_OF_ORDER',
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "rooms" INTEGER NOT NULL,
    "reason" TEXT,
    "externalCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoomClosure_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RoomClosure_tenantId_idx" ON "RoomClosure"("tenantId");

-- CreateIndex
CREATE INDEX "RoomClosure_hotelId_startDate_idx" ON "RoomClosure"("hotelId", "startDate");

-- CreateIndex
CREATE UNIQUE INDEX "RoomClosure_hotelId_externalCode_key" ON "RoomClosure"("hotelId", "externalCode");

-- CreateIndex
CREATE INDEX "Reservation_hotelId_reservationCode_idx" ON "Reservation"("hotelId", "reservationCode");

-- AddForeignKey
ALTER TABLE "RoomClosure" ADD CONSTRAINT "RoomClosure_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomClosure" ADD CONSTRAINT "RoomClosure_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoomClosure" ADD CONSTRAINT "RoomClosure_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "RoomType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "RoomType"("id") ON DELETE SET NULL ON UPDATE CASCADE;
