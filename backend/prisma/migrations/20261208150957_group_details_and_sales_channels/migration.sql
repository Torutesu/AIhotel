-- AlterTable
ALTER TABLE "GroupBooking" ADD COLUMN     "agent" TEXT,
ADD COLUMN     "certainty" INTEGER,
ADD COLUMN     "code" TEXT,
ADD COLUMN     "groupType" TEXT,
ADD COLUMN     "washRate" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "SalesChannel" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "commissionRate" DOUBLE PRECISION,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesChannel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalesChannel_tenantId_idx" ON "SalesChannel"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesChannel_hotelId_code_key" ON "SalesChannel"("hotelId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "GroupBooking_hotelId_code_key" ON "GroupBooking"("hotelId", "code");

-- AddForeignKey
ALTER TABLE "SalesChannel" ADD CONSTRAINT "SalesChannel_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesChannel" ADD CONSTRAINT "SalesChannel_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

