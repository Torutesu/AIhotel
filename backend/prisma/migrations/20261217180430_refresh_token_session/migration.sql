-- 同じ端末の回転で引き継ぐ識別子。DB側の既定も残し、
-- 移行中に古いアプリケーションが入れる行でも NOT NULL を崩さない
ALTER TABLE "RefreshToken" ADD COLUMN "sessionId" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE INDEX "RefreshToken_userId_sessionId_idx" ON "RefreshToken"("userId", "sessionId");
