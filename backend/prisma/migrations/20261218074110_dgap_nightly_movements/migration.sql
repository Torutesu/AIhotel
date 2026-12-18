-- AlterTable
ALTER TABLE "ReservationCapture" ADD COLUMN     "format" TEXT NOT NULL DEFAULT 'FULL';

-- CreateTable
CREATE TABLE "DgapRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "reservationCode" TEXT NOT NULL,
    "stayDate" DATE NOT NULL,
    "recordedOn" DATE NOT NULL,
    "operation" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "projection" JSONB NOT NULL,

    CONSTRAINT "DgapRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DgapMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "reservationCode" TEXT NOT NULL,
    "stayDate" DATE NOT NULL,
    "recordedOn" DATE NOT NULL,
    "roomTypeCode" TEXT NOT NULL,
    "reservationRoute" TEXT NOT NULL,
    "segment" "ReservationSegment",
    "rooms" INTEGER NOT NULL,
    "guests" INTEGER NOT NULL,
    "roomRevenueNet" BIGINT NOT NULL,
    "mealRevenueNet" BIGINT NOT NULL,

    CONSTRAINT "DgapMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DgapCancellation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "reservationCode" TEXT NOT NULL,
    "stayDate" DATE NOT NULL,
    "recordedOn" DATE NOT NULL,
    "bookedDate" DATE NOT NULL,
    "roomTypeCode" TEXT NOT NULL,
    "reservationRoute" TEXT NOT NULL,
    "segment" "ReservationSegment",
    "rooms" INTEGER NOT NULL,
    "guests" INTEGER NOT NULL,
    "roomRevenueNet" BIGINT NOT NULL,
    "mealRevenueNet" BIGINT NOT NULL,

    CONSTRAINT "DgapCancellation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DgapRevision_tenantId_idx" ON "DgapRevision"("tenantId");

-- CreateIndex
CREATE INDEX "DgapRevision_tenantId_hotelId_runId_idx" ON "DgapRevision"("tenantId", "hotelId", "runId");

-- CreateIndex
CREATE INDEX "DgapRevision_tenantId_hotelId_stayDate_capturedAt_idx" ON "DgapRevision"("tenantId", "hotelId", "stayDate", "capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DgapRevision_tenantId_hotelId_reservationCode_stayDate_reco_key" ON "DgapRevision"("tenantId", "hotelId", "reservationCode", "stayDate", "recordedOn");

-- CreateIndex
CREATE INDEX "DgapMovement_tenantId_idx" ON "DgapMovement"("tenantId");

-- CreateIndex
CREATE INDEX "DgapMovement_tenantId_hotelId_runId_idx" ON "DgapMovement"("tenantId", "hotelId", "runId");

-- CreateIndex
CREATE INDEX "DgapMovement_tenantId_hotelId_recordedOn_stayDate_roomTypeC_idx" ON "DgapMovement"("tenantId", "hotelId", "recordedOn", "stayDate", "roomTypeCode");

-- CreateIndex
CREATE INDEX "DgapCancellation_tenantId_idx" ON "DgapCancellation"("tenantId");

-- CreateIndex
CREATE INDEX "DgapCancellation_tenantId_hotelId_runId_idx" ON "DgapCancellation"("tenantId", "hotelId", "runId");

-- CreateIndex
CREATE UNIQUE INDEX "DgapCancellation_tenantId_hotelId_reservationCode_stayDate_key" ON "DgapCancellation"("tenantId", "hotelId", "reservationCode", "stayDate");

-- AddForeignKey
ALTER TABLE "DgapRevision" ADD CONSTRAINT "DgapRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DgapRevision" ADD CONSTRAINT "DgapRevision_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DgapMovement" ADD CONSTRAINT "DgapMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DgapMovement" ADD CONSTRAINT "DgapMovement_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DgapCancellation" ADD CONSTRAINT "DgapCancellation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DgapCancellation" ADD CONSTRAINT "DgapCancellation_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
