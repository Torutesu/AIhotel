-- AlterTable
ALTER TABLE "Hotel" ADD COLUMN     "scRateGroupCode" TEXT;

-- CreateTable
CREATE TABLE "SiteControllerCapture" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'TL_LINCOLN',
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "rateGroupCode" TEXT NOT NULL,
    "roomTypeCode" TEXT NOT NULL DEFAULT '',
    "stayFrom" DATE NOT NULL,
    "stayTo" DATE NOT NULL,
    "hash" TEXT NOT NULL,
    "rows" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteControllerCapture_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SiteControllerCapture_tenantId_idx" ON "SiteControllerCapture"("tenantId");

-- CreateIndex
CREATE INDEX "SiteControllerCapture_hotelId_rateGroupCode_roomTypeCode_ca_idx" ON "SiteControllerCapture"("hotelId", "rateGroupCode", "roomTypeCode", "capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SiteControllerCapture_hotelId_runId_key" ON "SiteControllerCapture"("hotelId", "runId");

-- AddForeignKey
ALTER TABLE "SiteControllerCapture" ADD CONSTRAINT "SiteControllerCapture_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteControllerCapture" ADD CONSTRAINT "SiteControllerCapture_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
