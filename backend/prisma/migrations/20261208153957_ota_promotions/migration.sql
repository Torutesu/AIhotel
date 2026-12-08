-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "cost" INTEGER,
ADD COLUMN     "deadline" DATE,
ADD COLUMN     "externalCode" TEXT,
ADD COLUMN     "fetchedAt" TIMESTAMP(3),
ADD COLUMN     "lastYearParticipation" TEXT,
ADD COLUMN     "participation" TEXT NOT NULL DEFAULT 'UNDECIDED',
ADD COLUMN     "redeemed" INTEGER,
ADD COLUMN     "sales" INTEGER,
ADD COLUMN     "stayEndDate" DATE,
ADD COLUMN     "stayStartDate" DATE;

-- CreateTable
CREATE TABLE "OtaAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hotelId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "facilityId" TEXT,
    "passwordExpiresOn" DATE,
    "lastStatus" TEXT,
    "lastMessage" TEXT,
    "lastFetchedAt" TIMESTAMP(3),
    "refreshRequestedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OtaAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OtaAccount_tenantId_idx" ON "OtaAccount"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "OtaAccount_hotelId_channel_key" ON "OtaAccount"("hotelId", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_hotelId_channel_externalCode_key" ON "Campaign"("hotelId", "channel", "externalCode");

-- AddForeignKey
ALTER TABLE "OtaAccount" ADD CONSTRAINT "OtaAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OtaAccount" ADD CONSTRAINT "OtaAccount_hotelId_fkey" FOREIGN KEY ("hotelId") REFERENCES "Hotel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

