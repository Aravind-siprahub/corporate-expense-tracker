-- CreateTable
CREATE TABLE "GlAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "parentId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GlAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GlAccount_organizationId_active_idx" ON "GlAccount"("organizationId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "GlAccount_organizationId_code_key" ON "GlAccount"("organizationId", "code");

-- CreateIndex
CREATE INDEX "Expense_glAccountId_idx" ON "Expense"("glAccountId");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "GlAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GlAccount" ADD CONSTRAINT "GlAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GlAccount" ADD CONSTRAINT "GlAccount_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "GlAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A parent account must not be its own parent.
ALTER TABLE "GlAccount" ADD CONSTRAINT "GlAccount_not_own_parent" CHECK ("parentId" IS NULL OR "parentId" <> "id");

-- Deny the Supabase public REST roles (no policies), same as every other table.
ALTER TABLE "GlAccount" ENABLE ROW LEVEL SECURITY;
