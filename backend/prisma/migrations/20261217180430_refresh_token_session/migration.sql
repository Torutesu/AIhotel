-- 同じ端末の回転で引き継ぐ識別子。DB側の既定も残し、
-- 移行中に古いアプリケーションが入れる行でも NOT NULL を崩さない
ALTER TABLE "RefreshToken" ADD COLUMN "sessionId" UUID NOT NULL DEFAULT gen_random_uuid();

-- 既存行には回転の親子関係が無く、どの行が同じ端末か後から確実には復元できない。
-- 行ごとの既定UUIDのままだと、移行前に回転したトークンでログアウトしても後続の
-- 有効な行を消せない。安全側に倒し、移行前の行は同じユーザーでは1つの端末として扱う
-- （複数端末を使っていた場合は、移行前の端末では一緒にログアウトされる）
WITH legacy_sessions AS MATERIALIZED (
  SELECT users."userId", gen_random_uuid() AS "sessionId"
  FROM (SELECT DISTINCT "userId" FROM "RefreshToken") AS users
)
UPDATE "RefreshToken" AS rt
SET "sessionId" = legacy_sessions."sessionId"
FROM legacy_sessions
WHERE rt."userId" = legacy_sessions."userId";

CREATE INDEX "RefreshToken_userId_sessionId_idx" ON "RefreshToken"("userId", "sessionId");
