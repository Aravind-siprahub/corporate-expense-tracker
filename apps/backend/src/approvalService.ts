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
import { notifyFinanceReview, notifyInApp } from './notifications';
import { HttpError } from './lib';

type Tx = Prisma.TransactionClient;

export const AUTO_APPROVAL_COMMENT =
  'Approved automatically: no rule asks for a review and the amount is below every approval threshold.';

/**
 * Decides who the expense waits for, or approves it automatically, inside the caller's transaction.
 * The expense must already be PENDING_APPROVAL. Returns the route taken (for notifications after the commit).
 */
export async function applyRouting(
  tx: Tx,
  a: { orgId: string; expenseId: string; submitterId: string; evaluation: Evaluation; actorId: string | null; ip: string | null; recheckUnassigned?: boolean; retryManagerReceipt?: boolean },
): Promise<Route> {
  const [org, memberRows, thresholdCount] = await Promise.all([
    tx.organization.findUniqueOrThrow({ where: { id: a.orgId }, select: { autoApproveEnabled: true } }),
    tx.orgMember.findMany({ where: { organizationId: a.orgId }, select: { id: true, managerId: true, active: true, role: true } }),
    tx.policy.count({ where: { organizationId: a.orgId, type: 'APPROVAL_THRESHOLD', active: true } }),
  ]);
  const members = new Map<string, RoutingMember>(memberRows.map((m) => [m.id, m]));
  const hasReceipt = members.get(a.submitterId)?.role === 'MANAGER' && !!(await tx.receipt.findFirst({
    where: { expenseId: a.expenseId, organizationId: a.orgId, uploaderId: a.submitterId },
    select: { id: true },
  }));
  const plan = route({
    submitterId: a.submitterId,
    members,
    hasReceipt,
    needsReview: a.evaluation.needsReview,
    anyThresholdExceeded: a.evaluation.thresholds.some((t) => t.exceeded),
    autoApproveEnabled: org.autoApproveEnabled && !a.recheckUnassigned,
    hasActiveThreshold: thresholdCount > 0,
  });
  if (a.retryManagerReceipt && (plan.kind !== 'AUTO' || plan.reason !== 'MANAGER_RECEIPT')) {
    throw new HttpError(409, 'This expense no longer qualifies for automatic manager receipt approval.');
  }
  if (a.recheckUnassigned && (
    a.evaluation.needsReview ||
    a.evaluation.thresholds.some((threshold) => threshold.exceeded)
  )) {
    throw new HttpError(409, 'Company policy requires an eligible reviewer for this expense.');
  }
  if (a.recheckUnassigned && !(plan.kind === 'AUTO' && plan.reason === 'SOLE_FINANCE_ADMIN')) {
    throw new HttpError(409, 'An eligible reviewer is available. This expense must follow its normal approval route.');
  }

  if (plan.kind === 'AUTO') {
    const r = await tx.expense.updateMany({
      where: {
        id: a.expenseId, organizationId: a.orgId,
        ...(a.recheckUnassigned
          ? { status: { in: ['PENDING_APPROVAL', 'PENDING_FINANCE_APPROVAL'] }, approverId: null }
          : { status: 'PENDING_APPROVAL' }),
      },
      data: { status: 'APPROVED', approverId: null },
    });
    if (a.recheckUnassigned && !r.count) throw new HttpError(409, 'This expense changed. Reload it and try again.');
    if (r.count) {
      const expense = await tx.expense.findUniqueOrThrow({ where: { id: a.expenseId } });
      await notifyInApp(tx, expense, [a.submitterId], 'APPROVED');
      if (plan.reason === 'MANAGER_RECEIPT') {
        await notifyFinanceReview(tx, expense, 'MANAGER_RECEIPT_APPROVED');
      }
      await tx.approval.create({
        data: {
          organizationId: a.orgId,
          expenseId: a.expenseId,
          approverId: null,
          tier: 'SYSTEM',
          decision: 'APPROVED',
          comment: plan.reason === 'SOLE_FINANCE_ADMIN'
            ? 'Approved by the system: no policy requires review and no other eligible approver is available.'
            : plan.reason === 'MANAGER_RECEIPT'
              ? 'Approved by the system under the manager receipt workflow.'
              : AUTO_APPROVAL_COMMENT,
        },
      });
      await audit(tx, {
        orgId: a.orgId,
        actorId: null,
        action: 'expense.auto_approved',
        entityType: 'Expense',
        entityId: a.expenseId,
        before: { status: 'PENDING_APPROVAL' },
        after: { status: 'APPROVED', ...(plan.reason ? { reason: plan.reason } : {}) },
        ip: a.ip,
      });
    }
    return plan;
  }

  const approverId = plan.kind === 'MANAGER' ? plan.approverId : null;
  const status = plan.kind === 'MANAGER' ? 'PENDING_MANAGER_APPROVAL' : 'PENDING_FINANCE_APPROVAL';
  const expense = await tx.expense.update({ where: { id: a.expenseId }, data: { approverId, status } });
  if (approverId) await notifyInApp(tx, expense, [approverId], 'ROUTED');
  else await notifyFinanceReview(tx, expense, plan.kind === 'MANAGER' ? 'MANAGER_REQUIRED' : 'FINANCE_REVIEW');
  await audit(tx, {
    orgId: a.orgId,
    actorId: a.actorId,
    action: 'expense.routed',
    entityType: 'Expense',
    entityId: a.expenseId,
    after: { to: plan.kind === 'MANAGER' ? 'MANAGER' : 'FINANCE_QUEUE', approverId, status },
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
      if (plan.reason !== 'MANAGER_RECEIPT' || e.sourceChannel === 'APP') {
        await notifyExpense(orgId, e.submitterId, e.id, { kind: 'text', text: autoApprovedText(expenseRef(e.id), e.amountMinor) });
      }
      return;
    }
    if (plan.kind === 'MANAGER' && !plan.approverId) return;
    const recipients = await prisma.orgMember.findMany({
      where:
        plan.kind === 'MANAGER'
          ? { id: plan.approverId!, organizationId: orgId, active: true, role: 'MANAGER' }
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
