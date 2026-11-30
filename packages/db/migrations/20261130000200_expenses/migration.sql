-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('DRAFT', 'NEEDS_CONFIRMATION', 'PENDING_APPROVAL', 'NEEDS_CLARIFICATION', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'COMPANY_CARD', 'OTHER');

-- CreateEnum
CREATE TYPE "ExpenseChannel" AS ENUM ('APP', 'WHATSAPP', 'SLACK', 'EMAIL');

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "submitterId" TEXT NOT NULL,
    "merchant" TEXT NOT NULL,
    "expenseDate" DATE NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "glAccountId" TEXT,
    "paymentMethod" "PaymentMethod" NOT NULL,
    "businessPurpose" TEXT NOT NULL,
    "projectRef" TEXT,
    "supplierGstin" TEXT,
    "invoiceNumber" TEXT,
    "taxCgstMinor" INTEGER,
    "taxSgstMinor" INTEGER,
    "taxIgstMinor" INTEGER,
    "taxTotalMinor" INTEGER,
    "sourceChannel" "ExpenseChannel" NOT NULL DEFAULT 'APP',
    "sourceMessageId" TEXT,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Expense_organizationId_status_idx" ON "Expense"("organizationId", "status");

-- CreateIndex
CREATE INDEX "Expense_organizationId_submitterId_expenseDate_idx" ON "Expense"("organizationId", "submitterId", "expenseDate");

-- CreateIndex
CREATE UNIQUE INDEX "Expense_organizationId_sourceChannel_sourceMessageId_key" ON "Expense"("organizationId", "sourceChannel", "sourceMessageId");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_submitterId_fkey" FOREIGN KEY ("submitterId") REFERENCES "OrgMember"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Rules the application also enforces, kept in the database as a second line of defence.
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_amount_positive" CHECK ("amountMinor" > 0);
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tax_non_negative" CHECK (
  COALESCE("taxCgstMinor", 0) >= 0 AND COALESCE("taxSgstMinor", 0) >= 0 AND
  COALESCE("taxIgstMinor", 0) >= 0 AND COALESCE("taxTotalMinor", 0) >= 0
);

-- Deny the Supabase public REST roles (no policies), same as every other table.
ALTER TABLE "Expense" ENABLE ROW LEVEL SECURITY;
