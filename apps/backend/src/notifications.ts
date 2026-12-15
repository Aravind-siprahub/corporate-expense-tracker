import prisma, { Prisma } from '@repo/db';

const titles = {
  ROUTED: 'Expense waiting for approval',
  MANAGER_REQUIRED: 'Expense needs a manager assigned',
  MANAGER_APPROVED: 'Manager approved · waiting for finance',
  FINANCE_REVIEW: 'Expense waiting for finance approval',
  MANAGER_RECEIPT_APPROVED: 'New approved manager receipt',
  APPROVED: 'Expense approved',
  REJECTED: 'Expense rejected',
  NEEDS_CLARIFICATION: 'Clarification requested',
  REIMBURSED: 'Expense reimbursed',
};

export async function notifyInApp(
  tx: Prisma.TransactionClient,
  expense: { id: string; organizationId: string; merchant: string },
  memberIds: string[],
  type: keyof typeof titles,
) {
  if (!memberIds.length) return;
  await tx.notification.createMany({
    data: memberIds.map((memberId) => ({
      ...(type === 'REIMBURSED' ? { id: `reimbursed:${expense.id}` } : {}),
      organizationId: expense.organizationId,
      expenseId: expense.id,
      memberId,
      type,
      title: titles[type],
      body: expense.merchant,
    })),
    skipDuplicates: true,
  });
}

export async function notifyFinanceReview(
  tx: Prisma.TransactionClient,
  expense: { id: string; organizationId: string; merchant: string; submitterId: string },
  type: 'FINANCE_REVIEW' | 'MANAGER_REQUIRED' | 'MANAGER_RECEIPT_APPROVED',
) {
  const members = await tx.orgMember.findMany({
    where: { organizationId: expense.organizationId, active: true, role: 'FINANCE_ADMIN', id: { not: expense.submitterId } },
    select: { id: true },
  });
  await notifyInApp(tx, expense, members.map((member) => member.id), type);
}

export function createApprovalReminders(cutoff: Date, organizationId?: string) {
  const scope = organizationId ? Prisma.sql`AND e."organizationId" = ${organizationId}` : Prisma.empty;
  // One reminder per recipient and submission. The primary key also deduplicates concurrent workers.
  return prisma.$executeRaw`
    INSERT INTO "Notification" ("id", "organizationId", "memberId", "type", "title", "body", "expenseId")
    SELECT reminder.id,
           e."organizationId", m."id", 'APPROVAL_REMINDER', 'Approval overdue', e."merchant", e."id"
    FROM "Expense" e
    JOIN "OrgMember" m ON m."organizationId" = e."organizationId"
      AND m."active" AND m."id" <> e."submitterId"
      AND (
        (e."status" = 'PENDING_MANAGER_APPROVAL' AND m."id" = e."approverId" AND m."role" = 'MANAGER')
        OR (e."status" = 'PENDING_FINANCE_APPROVAL' AND m."role" = 'FINANCE_ADMIN'
          AND (m."id" = e."approverId" OR e."approverId" IS NULL))
      )
    CROSS JOIN LATERAL (
      SELECT 'approval-reminder:' || e."id" || ':' || m."id" || ':' || e."submittedAt"::text AS id
    ) reminder
    WHERE e."status" IN ('PENDING_MANAGER_APPROVAL', 'PENDING_FINANCE_APPROVAL') AND e."submittedAt" < ${cutoff}
      ${scope}
      AND NOT EXISTS (SELECT 1 FROM "Notification" n WHERE n."id" = reminder.id)
    FOR SHARE OF e
    ON CONFLICT ("id") DO NOTHING
  `;
}

export function approvalReminderCutoff(now = Date.now()) {
  const configured = Number(process.env.APPROVAL_REMINDER_DAYS ?? 3);
  const days = Number.isInteger(configured) && configured >= 1 && configured <= 365 ? configured : 3;
  return new Date(now - days * 86_400_000);
}

export function startApprovalReminders() {
  async function run() {
    try {
      await createApprovalReminders(approvalReminderCutoff());
    } catch (error) {
      console.error('[approval reminders] Sweep failed', error);
    } finally {
      setTimeout(run, 60 * 60 * 1000).unref();
    }
  }
  void run();
}
