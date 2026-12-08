-- AlterTable
ALTER TABLE "Reservation" ADD COLUMN     "region" TEXT;

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN     "analysis" JSONB NOT NULL DEFAULT '{}';

