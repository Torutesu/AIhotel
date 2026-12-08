-- CreateEnum
CREATE TYPE "IntegrationRunStatus" AS ENUM ('SUCCEEDED', 'FAILED', 'ABORTED');

-- CreateTable
CREATE TABLE "IntegrationRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "integrationKeyId" TEXT,
    "kind" TEXT NOT NULL,
    "status" "IntegrationRunStatus" NOT NULL,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "rowCount" INTEGER,
    "httpStatus" INTEGER,
    "message" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "clientIp" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IntegrationRun_tenantId_idx" ON "IntegrationRun"("tenantId");

-- CreateIndex
CREATE INDEX "IntegrationRun_hotelId_createdAt_idx" ON "IntegrationRun"("hotelId", "createdAt");

-- CreateIndex
CREATE INDEX "IntegrationRun_integrationKeyId_idx" ON "IntegrationRun"("integrationKeyId");

-- AddForeignKey
ALTER TABLE "IntegrationRun" ADD CONSTRAINT "IntegrationRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationRun" ADD CONSTRAINT "IntegrationRun_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationRun" ADD CONSTRAINT "IntegrationRun_integrationKeyId_fkey" FOREIGN KEY ("integrationKeyId") REFERENCES "IntegrationKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;
