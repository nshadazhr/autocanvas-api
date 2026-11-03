-- Historical operations deliberately remain unknown; never infer original text from an edited story.
ALTER TABLE "UsageBillingReservation"
  ADD COLUMN "inputCharacters" INTEGER,
  ADD COLUMN "environment" TEXT,
  ADD COLUMN "workOutcome" TEXT;
CREATE INDEX "UsageBillingReservation_environment_createdAt_idx"
  ON "UsageBillingReservation"("environment", "createdAt");
