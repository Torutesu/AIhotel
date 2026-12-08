-- CreateEnum
CREATE TYPE "DayClass" AS ENUM ('HOLIDAY_EVE', 'HOLIDAY', 'WEEKDAY');

-- CreateTable
CREATE TABLE "DayClassOverride" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "dayClass" "DayClass" NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DayClassOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DayClassOverride_tenantId_idx" ON "DayClassOverride"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "DayClassOverride_hotelId_date_key" ON "DayClassOverride"("hotelId", "date");

-- AddForeignKey
ALTER TABLE "DayClassOverride" ADD CONSTRAINT "DayClassOverride_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayClassOverride" ADD CONSTRAINT "DayClassOverride_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

