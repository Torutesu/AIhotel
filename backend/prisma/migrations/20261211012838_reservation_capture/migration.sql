-- CreateTable
CREATE TABLE "ReservationCapture" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "stayFrom" DATE NOT NULL,
    "stayTo" DATE NOT NULL,
    "expectedChunks" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'STAGING',
    "committedAt" TIMESTAMP(3),
    "recomputeStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "recomputeLease" TIMESTAMP(3),
    "recomputeError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReservationCapture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReservationCaptureChunk" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "captureId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "rows" JSONB NOT NULL,

    CONSTRAINT "ReservationCaptureChunk_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReservationCapture_tenantId_idx" ON "ReservationCapture"("tenantId");

-- CreateIndex
CREATE INDEX "ReservationCapture_hotelId_capturedAt_idx" ON "ReservationCapture"("hotelId", "capturedAt");

-- CreateIndex
CREATE INDEX "ReservationCapture_status_recomputeStatus_idx" ON "ReservationCapture"("status", "recomputeStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ReservationCapture_hotelId_runId_key" ON "ReservationCapture"("hotelId", "runId");

-- CreateIndex
CREATE INDEX "ReservationCaptureChunk_tenantId_idx" ON "ReservationCaptureChunk"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ReservationCaptureChunk_captureId_index_key" ON "ReservationCaptureChunk"("captureId", "index");

-- AddForeignKey
ALTER TABLE "ReservationCapture" ADD CONSTRAINT "ReservationCapture_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationCapture" ADD CONSTRAINT "ReservationCapture_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationCaptureChunk" ADD CONSTRAINT "ReservationCaptureChunk_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationCaptureChunk" ADD CONSTRAINT "ReservationCaptureChunk_captureId_fkey" FOREIGN KEY ("captureId") REFERENCES "ReservationCapture"("id") ON DELETE CASCADE ON UPDATE CASCADE;
