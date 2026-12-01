-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "chatRetentionDays" INTEGER,
ADD COLUMN     "receiptRetentionDays" INTEGER;

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "hash" TEXT,
ADD COLUMN     "prevHash" TEXT,
ADD COLUMN     "seq" SERIAL NOT NULL;

-- AlterTable
ALTER TABLE "Receipt" ADD COLUMN     "fileDeletedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_seq_key" ON "AuditLog"("seq");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_seq_idx" ON "AuditLog"("organizationId", "seq");
