-- CreateEnum
CREATE TYPE "ReimbursementStatus" AS ENUM ('PENDING', 'REIMBURSED');

-- CreateTable
CREATE TABLE "Reimbursement" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "status" "ReimbursementStatus" NOT NULL DEFAULT 'PENDING',
    "reimbursedAt" DATE,
    "reference" TEXT,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reimbursement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Reimbursement_expenseId_key" ON "Reimbursement"("expenseId");

-- CreateIndex
CREATE INDEX "Reimbursement_organizationId_status_idx" ON "Reimbursement"("organizationId", "status");

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reimbursement" ADD CONSTRAINT "Reimbursement_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "OrgMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enable Row Level Security (Supabase exposes public tables through PostgREST unless RLS is enabled with no policies)
ALTER TABLE "Reimbursement" ENABLE ROW LEVEL SECURITY;
