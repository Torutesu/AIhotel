-- CreateTable
CREATE TABLE "RankApprovalMonth" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "entries" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RankApprovalMonth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RankApprovalMonth_tenantId_idx" ON "RankApprovalMonth"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "RankApprovalMonth_hotelId_year_month_key" ON "RankApprovalMonth"("hotelId", "year", "month");

-- AddForeignKey
ALTER TABLE "RankApprovalMonth" ADD CONSTRAINT "RankApprovalMonth_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RankApprovalMonth" ADD CONSTRAINT "RankApprovalMonth_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
