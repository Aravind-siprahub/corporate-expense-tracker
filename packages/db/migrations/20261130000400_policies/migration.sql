-- CreateEnum
CREATE TYPE "PolicyType" AS ENUM ('PER_EXPENSE_LIMIT', 'DAILY_LIMIT', 'RECEIPT_REQUIRED_ABOVE', 'GST_REQUIRED_ABOVE', 'APPROVAL_THRESHOLD', 'DUPLICATE_WINDOW');

-- CreateEnum
CREATE TYPE "PolicySeverity" AS ENUM ('WARN', 'REQUIRE_REVIEW', 'BLOCK');

-- CreateTable
CREATE TABLE "Policy" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PolicyType" NOT NULL,
    "params" JSONB NOT NULL,
    "severity" "PolicySeverity" NOT NULL DEFAULT 'WARN',
    "glAccountId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PolicyViolation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "policyName" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "ruleSnapshot" JSONB NOT NULL,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "severity" "PolicySeverity" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolicyViolation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Policy_organizationId_active_idx" ON "Policy"("organizationId", "active");

-- CreateIndex
CREATE INDEX "PolicyViolation_organizationId_expenseId_idx" ON "PolicyViolation"("organizationId", "expenseId");

-- CreateIndex
CREATE INDEX "PolicyViolation_policyId_idx" ON "PolicyViolation"("policyId");

-- AddForeignKey
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "GlAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolicyViolation" ADD CONSTRAINT "PolicyViolation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolicyViolation" ADD CONSTRAINT "PolicyViolation_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolicyViolation" ADD CONSTRAINT "PolicyViolation_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "Policy"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Deny the Supabase public REST roles (no policies), same as every other table.
ALTER TABLE "Policy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PolicyViolation" ENABLE ROW LEVEL SECURITY;
