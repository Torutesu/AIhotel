/*
  Warnings:

  - A unique constraint covering the columns `[hotelId,source,capturedAt]` on the table `ReviewScore` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "ReviewScore_hotelId_source_capturedAt_idx";

-- CreateIndex
CREATE UNIQUE INDEX "ReviewScore_hotelId_source_capturedAt_key" ON "ReviewScore"("hotelId", "source", "capturedAt");
