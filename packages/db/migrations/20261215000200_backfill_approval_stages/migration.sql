UPDATE "Expense" AS e
SET "status" = CASE WHEN s."role" = 'EMPLOYEE'
  THEN 'PENDING_MANAGER_APPROVAL'::"ExpenseStatus"
  ELSE 'PENDING_FINANCE_APPROVAL'::"ExpenseStatus" END,
  "approverId" = CASE WHEN s."role" = 'EMPLOYEE' THEN (
    SELECT m."id"
    FROM "OrgMember" m
    WHERE m."organizationId" = e."organizationId" AND m."active"
      AND m."role" = 'MANAGER' AND m."id" <> e."submitterId"
      AND m."id" IN (e."approverId", s."managerId")
    ORDER BY (m."id" = e."approverId") DESC NULLS LAST
    LIMIT 1
  ) ELSE NULL END
FROM "OrgMember" s
WHERE s."id" = e."submitterId" AND s."organizationId" = e."organizationId"
  AND e."status" = 'PENDING_APPROVAL';
