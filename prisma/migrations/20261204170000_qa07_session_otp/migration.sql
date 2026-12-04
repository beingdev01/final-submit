-- QA fixes (brief 07): a login remembers the OTP that created it, so the same
-- browser can present it again after a client-side failure. Additive.
ALTER TABLE "Session" ADD COLUMN "otpHash" TEXT;
