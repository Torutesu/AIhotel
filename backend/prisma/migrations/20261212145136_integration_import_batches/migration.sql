-- CreateEnum
CREATE TYPE "IntegrationImportBatchStatus" AS ENUM ('RECEIVING', 'COMPLETED');

-- CreateTable
CREATE TABLE "IntegrationImportBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "batchKey" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "chunkCount" INTEGER NOT NULL,
    "stayFrom" DATE NOT NULL,
    "stayTo" DATE NOT NULL,
    "status" "IntegrationImportBatchStatus" NOT NULL DEFAULT 'RECEIVING',
    "result" JSONB,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationImportChunk" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "chunkIndex" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationImportChunk_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IntegrationImportBatch_tenantId_idx" ON "IntegrationImportBatch"("tenantId");

-- CreateIndex
CREATE INDEX "IntegrationImportBatch_hotelId_createdAt_idx" ON "IntegrationImportBatch"("hotelId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationImportBatch_tenantId_hotelId_kind_batchKey_key" ON "IntegrationImportBatch"("tenantId", "hotelId", "kind", "batchKey");

-- CreateIndex
CREATE INDEX "IntegrationImportChunk_tenantId_idx" ON "IntegrationImportChunk"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationImportChunk_batchId_chunkIndex_key" ON "IntegrationImportChunk"("batchId", "chunkIndex");

-- AddForeignKey
ALTER TABLE "IntegrationImportBatch" ADD CONSTRAINT "IntegrationImportBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationImportBatch" ADD CONSTRAINT "IntegrationImportBatch_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationImportChunk" ADD CONSTRAINT "IntegrationImportChunk_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationImportChunk" ADD CONSTRAINT "IntegrationImportChunk_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "IntegrationImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
