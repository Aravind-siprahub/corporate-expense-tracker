// Applies approval routing when an expense enters "pending approval", and sends the emails.
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import { audit } from './audit';
import { route, type Route, type RoutingMember } from './approvalRouting';
import { approvalRequestEmail, decisionEmail } from './emailTemplates';
import { WEB_URL, sendMail } from './mail';
import { notifyChat, notifyExpense } from './channels/notify';
import { approvedText, autoApprovedText, clarificationMessage, expenseRef, rejectedText } from './pipeline/interactive';
import { inr, type Evaluation } from './policyEngine';
import { notifyInApp } from './notifications';

type Tx = Prisma.TransactionClient;

export const AUTO_APPROVAL_COMMENT =
  'Approved automatically: no rule asks for a review and the amount is below every approval threshold.';

/**
 * Decides who the expense waits for, or approves it automatically, inside the caller's transaction.
 * The expense must already be PENDING_APPROVAL. Returns the route taken (for notifications after the commit).
 */
export async function applyRouting(
  tx: Tx,
  a: { orgId: string; expenseId: string; submitterId: string; evaluation: Evaluation; actorId: string | null; ip: string | null },
): Promise<Route> {
  const [org, memberRows, thresholdCount] = await Promise.all([
    tx.organization.findUniqueOrThrow({ where: { id: a.orgId }, select: { autoApproveEnabled: true } }),
    tx.orgMember.findMany({ where: { organizationId: a.orgId }, select: { id: true, managerId: true, active: true, role: true } }),
    tx.policy.count({ where: { organizationId: a.orgId, type: 'APPROVAL_THRESHOLD', active: true } }),
  ]);
  const members = new Map<string, RoutingMember>(memberRows.map((m) => [m.id, m]));
  const plan = route({
    submitterId: a.submitterId,
    members,
    needsReview: a.evaluation.needsReview,
    anyThresholdExceeded: a.evaluation.thresholds.some((t) => t.exceeded),
    autoApproveEnabled: org.autoApproveEnabled,
    hasActiveThreshold: thresholdCount > 0,
  });

  if (plan.kind === 'AUTO') {
    const r = await tx.expense.updateMany({
      where: { id: a.expenseId, organizationId: a.orgId, status: 'PENDING_APPROVAL' },
      data: { status: 'APPROVED', approverId: null },
    });
    if (r.count) {
      const expense = await tx.expense.findUniqueOrThrow({ where: { id: a.expenseId } });
      await notifyInApp(tx, expense, [a.submitterId], 'APPROVED');
      await tx.approval.create({
        data: {
          organizationId: a.orgId,
          expenseId: a.expenseId,
          approverId: null,
          tier: 'SYSTEM',
          decision: 'APPROVED',
          comment: AUTO_APPROVAL_COMMENT,
        },
      });
      await audit(tx, {
        orgId: a.orgId,
        actorId: null,
        action: 'expense.auto_approved',
        entityType: 'Expense',
        entityId: a.expenseId,
        before: { status: 'PENDING_APPROVAL' },
        after: { status: 'APPROVED' },
        ip: a.ip,
      });
    }
    return plan;
  }

  const approverId = plan.kind === 'MANAGER' ? plan.approverId : null;
  const expense = await tx.expense.update({ where: { id: a.expenseId }, data: { approverId } });
  const recipients = approverId
    ? [approverId]
    : memberRows.filter((m) => m.active && m.role === 'FINANCE_ADMIN' && m.id !== a.submitterId).map((m) => m.id);
  await notifyInApp(tx, expense, recipients, 'ROUTED');
  await audit(tx, {
    orgId: a.orgId,
    actorId: a.actorId,
    action: 'expense.routed',
    entityType: 'Expense',
    entityId: a.expenseId,
    after: { to: plan.kind === 'MANAGER' ? 'MANAGER' : 'FINANCE_QUEUE', approverId },
    ip: a.ip,
  });
  return plan;
}

// ── Emails (sent after the change is saved; a mail problem never fails the request) ──

const linkTo = (id: string) => `${WEB_URL}/expenses/${id}`;

async function safely(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    console.warn(`[approvals] ${what} email failed:`, (e as Error).message);
  }
}

/** Tells the right people an expense is waiting (or, for an automatic approval, tells the submitter). */
export function notifyRouted(orgId: string, expenseId: string, plan: Route, needsReview: boolean) {
  return safely('routing', async () => {
    const e = await prisma.expense.findFirst({
      where: { id: expenseId, organizationId: orgId },
      include: { submitter: { include: { user: { select: { name: true, email: true } } } } },
    });
    if (!e) return;
    const amount = inr(e.amountMinor);
    if (plan.kind === 'AUTO') {
      const m = decisionEmail({
        name: e.submitter.user.name,
        merchant: e.merchant,
        amount,
        decision: 'APPROVED',
        automatic: true,
        decidedBy: null,
        comment: null,
        link: linkTo(e.id),
      });
      await sendMail(e.submitter.user.email, m.subject, m.text, m.html);
      await notifyExpense(orgId, e.submitterId, e.id, { kind: 'text', text: autoApprovedText(expenseRef(e.id), e.amountMinor) });
      return;
    }
    const recipients = await prisma.orgMember.findMany({
      where:
        plan.kind === 'MANAGER'
          ? { id: plan.approverId, organizationId: orgId, active: true }
          : { organizationId: orgId, role: 'FINANCE_ADMIN', active: true, id: { not: e.submitterId } },
      include: { user: { select: { name: true, email: true } } },
    });
    for (const r of recipients) {
      const m = approvalRequestEmail({
        approverName: r.user.name,
        submitterName: e.submitter.user.name,
        merchant: e.merchant,
        amount,
        purpose: e.businessPurpose,
        needsReview,
        link: linkTo(e.id),
      });
      await sendMail(r.user.email, m.subject, m.text, m.html);
      await notifyChat(orgId, r.id, `${e.submitter.user.name} submitted ${e.merchant}, ${amount}, for your approval. Open the Expense Tracker to review it.`);
    }
  });
}

export function notifyDecision(
  orgId: string,
  expenseId: string,
  decision: 'APPROVED' | 'REJECTED' | 'NEEDS_CLARIFICATION',
  comment: string | null,
  decidedBy: string,
) {
  return safely('decision', async () => {
    const e = await prisma.expense.findFirst({
      where: { id: expenseId, organizationId: orgId },
      include: { submitter: { include: { user: { select: { name: true, email: true } } } } },
    });
    if (!e) return;
    const m = decisionEmail({
      name: e.submitter.user.name,
      merchant: e.merchant,
      amount: inr(e.amountMinor),
      decision,
      automatic: false,
      decidedBy,
      comment,
      link: linkTo(e.id),
    });
    await sendMail(e.submitter.user.email, m.subject, m.text, m.html);
    // The employee hears it in the same words whichever way it was decided; WhatsApp adds a button to answer a question.
    const ref = expenseRef(e.id);
    await notifyExpense(
      orgId,
      e.submitterId,
      e.id,
      decision === 'APPROVED'
        ? { kind: 'text', text: approvedText(ref, e.amountMinor) }
        : decision === 'REJECTED'
          ? { kind: 'text', text: rejectedText(ref, comment) }
          : clarificationMessage(e.id, ref, comment),
    );
  });
}
