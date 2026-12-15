BEGIN;

CREATE TABLE "Department" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "name" TEXT NOT NULL,
    "costCentre" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Department_organizationId_name_key" ON "Department" ("organizationId", "name");
ALTER TABLE "Department" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "OrgMember" ADD COLUMN "departmentId" TEXT REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "OrgMember_departmentId_idx" ON "OrgMember" ("departmentId");

ALTER TABLE "PolicyViolation"
    ADD COLUMN "waivedById" TEXT REFERENCES "OrgMember"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD COLUMN "waiverReason" TEXT,
    ADD COLUMN "waivedAt" TIMESTAMP(3);

COMMIT;
