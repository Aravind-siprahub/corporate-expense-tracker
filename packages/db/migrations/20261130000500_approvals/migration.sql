-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVED', 'REJECTED', 'NEEDS_CLARIFICATION');

-- CreateEnum
CREATE TYPE "ApprovalTier" AS ENUM ('MANAGER', 'FINANCE', 'SYSTEM');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "autoApproveEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "approverId" TEXT;

-- CreateTable
CREATE TABLE "Approval" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "approverId" TEXT,
    "tier" "ApprovalTier" NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "comment" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Approval_organizationId_expenseId_idx" ON "Approval"("organizationId", "expenseId");

-- CreateIndex
CREATE INDEX "Approval_organizationId_approverId_decidedAt_idx" ON "Approval"("organizationId", "approverId", "decidedAt");

-- CreateIndex
CREATE INDEX "Expense_organizationId_approverId_status_idx" ON "Expense"("organizationId", "approverId", "status");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "OrgMember"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- The approval record is insert-only: reject any UPDATE, DELETE or TRUNCATE, whatever role is connected.
CREATE OR REPLACE FUNCTION approval_block_changes() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Approval is insert-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER approval_no_update_delete
BEFORE UPDATE OR DELETE ON "Approval"
FOR EACH ROW EXECUTE FUNCTION approval_block_changes();

CREATE TRIGGER approval_no_truncate
BEFORE TRUNCATE ON "Approval"
FOR EACH STATEMENT EXECUTE FUNCTION approval_block_changes();

-- A decision needs a person unless it is the automatic (SYSTEM) one.
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_person_or_system" CHECK (
  ("tier" = 'SYSTEM' AND "approverId" IS NULL AND "decision" = 'APPROVED')
  OR ("tier" <> 'SYSTEM' AND "approverId" IS NOT NULL)
);

-- Deny the Supabase public REST roles (no policies), same as every other table.
ALTER TABLE "Approval" ENABLE ROW LEVEL SECURITY;
