-- 同じホテル・同じ連携アラートの未解決アラートは1件だけにする。
-- これまでの競合で重複していた分は、確認済みを優先し、古い1件を残して解決済みにしてから索引を張る。
-- 連携以外の ruleKey（料金・競合価格の監視など）は別の更新方針があるため、この索引の対象にしない。
WITH ranked AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "hotelId", "ruleKey"
      ORDER BY CASE WHEN "status" = 'ACKNOWLEDGED' THEN 0 ELSE 1 END, "detectedAt" ASC, "id" ASC
    ) AS rn
  FROM "Alert"
  WHERE "ruleKey" IS NOT NULL
    AND "status" IN ('OPEN', 'ACKNOWLEDGED')
    AND (("ruleKey" ~ '^INTEGRATION_') OR "ruleKey" = 'DATA_STALE')
)
UPDATE "Alert" AS alert
SET
  "status" = 'RESOLVED',
  "resolvedAt" = COALESCE(alert."resolvedAt", now()),
  "updatedAt" = now()
FROM ranked
WHERE alert."id" = ranked."id"
  AND ranked.rn > 1;

CREATE UNIQUE INDEX "Alert_hotelId_ruleKey_open_key"
ON "Alert" ("hotelId", "ruleKey")
WHERE "ruleKey" IS NOT NULL
  AND "status" IN ('OPEN', 'ACKNOWLEDGED')
  AND (("ruleKey" ~ '^INTEGRATION_') OR "ruleKey" = 'DATA_STALE');
