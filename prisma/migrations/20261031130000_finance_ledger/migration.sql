-- CreateTable
CREATE TABLE "FinanceRate" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "billingRoute" TEXT NOT NULL DEFAULT 'DIRECT',
    "currency" TEXT NOT NULL,
    "fxToInr" DECIMAL(24,8) NOT NULL,
    "unitRates" JSONB NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "actorId" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceUsage" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "requestedModel" TEXT NOT NULL,
    "servedModel" TEXT,
    "billingRoute" TEXT NOT NULL DEFAULT 'DIRECT',
    "requestId" TEXT,
    "userId" INTEGER,
    "storyId" INTEGER,
    "creditReference" TEXT,
    "analysisAttemptId" TEXT,
    "feature" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "granularity" TEXT NOT NULL DEFAULT 'SDK_CALL',
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "httpStatus" INTEGER,
    "units" JSONB,
    "usageComplete" BOOLEAN NOT NULL DEFAULT false,
    "rateId" TEXT,
    "rateSnapshot" JSONB,
    "estimatedInr" DECIMAL(24,8),
    "confirmedInr" DECIMAL(24,8),
    "reconciliationNote" TEXT,
    "reconciledBy" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinanceUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancePayment" (
    "id" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "environment" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "grossInr" DECIMAL(24,8) NOT NULL,
    "feeInr" DECIMAL(24,8),
    "feeTaxInr" DECIMAL(24,8),
    "salesTaxInr" DECIMAL(24,8),
    "refundedInr" DECIMAL(24,8) NOT NULL DEFAULT 0,
    "deductionsVerified" BOOLEAN NOT NULL DEFAULT false,
    "reviewRequired" BOOLEAN NOT NULL DEFAULT false,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceCreditLot" (
    "sequence" SERIAL NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'unclassified',
    "id" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "purchaseId" TEXT,
    "kind" TEXT NOT NULL,
    "issued" INTEGER NOT NULL,
    "remaining" INTEGER NOT NULL,
    "grossUnitInr" DECIMAL(24,12),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceCreditLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceCreditAllocation" (
    "environment" TEXT NOT NULL DEFAULT 'unclassified',
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "creditReference" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "storyId" INTEGER,
    "lotId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "FinanceCreditAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceExpense" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amount" DECIMAL(24,8) NOT NULL,
    "fxToInr" DECIMAL(24,8) NOT NULL,
    "amountInr" DECIMAL(24,8) NOT NULL,
    "status" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "recurrence" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "actorId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceExpense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceStatement" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "billingRoute" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amount" DECIMAL(24,8) NOT NULL,
    "fxToInr" DECIMAL(24,8) NOT NULL,
    "amountInr" DECIMAL(24,8) NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "note" TEXT NOT NULL,
    "actorId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancePeriodReview" (
    "id" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "expensesComplete" BOOLEAN NOT NULL,
    "billingComplete" BOOLEAN NOT NULL,
    "note" TEXT NOT NULL,
    "actorId" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancePeriodReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceAudit" (
    "id" TEXT NOT NULL,
    "actorId" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinanceAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRate_requestId_key" ON "FinanceRate"("requestId");

-- CreateIndex
CREATE INDEX "FinanceRate_provider_model_effectiveFrom_idx" ON "FinanceRate"("provider", "model", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceRate_provider_model_billingRoute_effectiveFrom_key" ON "FinanceRate"("provider", "model", "billingRoute", "effectiveFrom");

-- CreateIndex
CREATE INDEX "FinanceUsage_environment_startedAt_idx" ON "FinanceUsage"("environment", "startedAt");

-- CreateIndex
CREATE INDEX "FinanceUsage_provider_requestedModel_startedAt_idx" ON "FinanceUsage"("provider", "requestedModel", "startedAt");

-- CreateIndex
CREATE INDEX "FinanceUsage_creditReference_idx" ON "FinanceUsage"("creditReference");

-- CreateIndex
CREATE INDEX "FinanceUsage_analysisAttemptId_idx" ON "FinanceUsage"("analysisAttemptId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancePayment_purchaseId_key" ON "FinancePayment"("purchaseId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancePayment_paymentId_key" ON "FinancePayment"("paymentId");

-- CreateIndex
CREATE INDEX "FinancePayment_environment_capturedAt_idx" ON "FinancePayment"("environment", "capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceCreditLot_sequence_key" ON "FinanceCreditLot"("sequence");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceCreditLot_reference_key" ON "FinanceCreditLot"("reference");

-- CreateIndex
CREATE INDEX "FinanceCreditLot_userId_createdAt_id_idx" ON "FinanceCreditLot"("userId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "FinanceCreditAllocation_status_settledAt_idx" ON "FinanceCreditAllocation"("status", "settledAt");

-- CreateIndex
CREATE INDEX "FinanceCreditAllocation_creditReference_idx" ON "FinanceCreditAllocation"("creditReference");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceCreditAllocation_transactionId_lotId_key" ON "FinanceCreditAllocation"("transactionId", "lotId");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceExpense_requestId_key" ON "FinanceExpense"("requestId");

-- CreateIndex
CREATE INDEX "FinanceExpense_environment_periodStart_periodEnd_idx" ON "FinanceExpense"("environment", "periodStart", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceExpense_service_reference_key" ON "FinanceExpense"("service", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceStatement_requestId_key" ON "FinanceStatement"("requestId");

-- CreateIndex
CREATE INDEX "FinanceStatement_environment_periodStart_periodEnd_idx" ON "FinanceStatement"("environment", "periodStart", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "FinanceStatement_provider_billingRoute_reference_key" ON "FinanceStatement"("provider", "billingRoute", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "FinancePeriodReview_environment_periodStart_periodEnd_key" ON "FinancePeriodReview"("environment", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "FinanceAudit_createdAt_idx" ON "FinanceAudit"("createdAt");

-- AddForeignKey
ALTER TABLE "FinanceCreditAllocation" ADD CONSTRAINT "FinanceCreditAllocation_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "FinanceCreditLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

