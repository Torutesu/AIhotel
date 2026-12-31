-- 取消 → 復活 → 再取消 を記録日ごとに残す（以前は2回目の取消でその日の全変更が拒否された）
CREATE UNIQUE INDEX "DgapCancellation_tenantId_hotelId_reservationCode_stayDate__key" ON "DgapCancellation"("tenantId", "hotelId", "reservationCode", "stayDate", "recordedOn");
DROP INDEX "DgapCancellation_tenantId_hotelId_reservationCode_stayDate_key";

-- 送れなかった通知の送り直し。既存のアラートは通知済みとして扱い、反映の直後に古い通知を送り直さない
ALTER TABLE "Alert" ADD COLUMN "notifiedAt" TIMESTAMP(3);
UPDATE "Alert" SET "notifiedAt" = "detectedAt";
