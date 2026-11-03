-- AlterTable
ALTER TABLE "FinanceCreditAllocation" ADD COLUMN     "reservedQuantity" INTEGER;

-- CreateTable
CREATE TABLE "UsageBillingReservation" (
    "reference" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "storyId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "heldCredits" INTEGER NOT NULL,
    "chargedCredits" INTEGER,
    "calculatedCredits" INTEGER,
    "providerCostInr" DECIMAL(24,8),
    "marginBps" INTEGER NOT NULL,
    "overheadBps" INTEGER NOT NULL,
    "creditValuePaise" INTEGER NOT NULL,
    "freeOffer" BOOLEAN NOT NULL,
    "providerCalls" INTEGER NOT NULL DEFAULT 0,
    "reviewReason" TEXT,
    "sourceNote" TEXT,
    "actorId" INTEGER,
    "reconciliationRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "UsageBillingReservation_pkey" PRIMARY KEY ("reference")
);

-- CreateIndex
CREATE UNIQUE INDEX "UsageBillingReservation_transactionId_key" ON "UsageBillingReservation"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "UsageBillingReservation_reconciliationRequestId_key" ON "UsageBillingReservation"("reconciliationRequestId");

-- CreateIndex
CREATE INDEX "UsageBillingReservation_status_createdAt_idx" ON "UsageBillingReservation"("status", "createdAt");

-- CreateIndex
CREATE INDEX "UsageBillingReservation_userId_createdAt_idx" ON "UsageBillingReservation"("userId", "createdAt");
