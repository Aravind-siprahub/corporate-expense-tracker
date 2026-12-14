CREATE TABLE "Notification" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "memberId" TEXT NOT NULL REFERENCES "OrgMember"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "expenseId" TEXT REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "Notification_organizationId_memberId_createdAt_id_idx"
ON "Notification" ("organizationId", "memberId", "createdAt", "id");
CREATE INDEX "Notification_organizationId_memberId_readAt_idx"
ON "Notification" ("organizationId", "memberId", "readAt");
CREATE INDEX "Notification_expenseId_idx" ON "Notification" ("expenseId");

ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;
