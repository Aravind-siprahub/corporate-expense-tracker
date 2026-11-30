-- CreateEnum
CREATE TYPE "ExtractionStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "aiConfidence" DOUBLE PRECISION,
ADD COLUMN     "aiExtractedJson" JSONB,
ADD COLUMN     "fieldConfidence" JSONB;

-- CreateTable
CREATE TABLE "Receipt" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "expenseId" TEXT,
    "uploaderId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "pageCount" INTEGER NOT NULL DEFAULT 1,
    "extractionStatus" "ExtractionStatus" NOT NULL DEFAULT 'PENDING',
    "extractedJson" JSONB,
    "extractionModel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Receipt_organizationId_sha256_idx" ON "Receipt"("organizationId", "sha256");

-- CreateIndex
CREATE INDEX "Receipt_organizationId_expenseId_idx" ON "Receipt"("organizationId", "expenseId");

-- CreateIndex
CREATE INDEX "Receipt_organizationId_uploaderId_idx" ON "Receipt"("organizationId", "uploaderId");

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_uploaderId_fkey" FOREIGN KEY ("uploaderId") REFERENCES "OrgMember"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Deny the Supabase public REST roles (no policies), same as every other table.
ALTER TABLE "Receipt" ENABLE ROW LEVEL SECURITY;
