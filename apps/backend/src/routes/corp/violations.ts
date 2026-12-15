import { Router } from 'express';
import prisma from '@repo/db';
import { WaiveViolationSchema } from '@repo/validators';
import { audit, clientIp } from '../../audit';
import { approvalStage, canDecide } from '../../approvalRouting';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';

export const violations = Router();

violations.post('/corp/violations/:id/waive', requireOrg, requireRole('MANAGER', 'FINANCE_ADMIN'), wrap(async (req, res) => {
  const { reason } = parse<{ reason: string }>(WaiveViolationSchema, req.body);
  const orgId = req.ctx.orgId!;
  const actorId = req.ctx.memberId!;
  const waiver = await prisma.$transaction(async (tx) => {
    const violation = await tx.policyViolation.findFirst({
      where: { id: req.params.id, organizationId: orgId, expense: { organizationId: orgId } },
      include: { expense: { include: { submitter: true } } },
    });
    if (!violation) throw new HttpError(404, 'Violation not found');
    const { expense } = violation;
    const permission = canDecide({
      actor: { id: actorId, role: req.ctx.role! },
      submitterId: expense.submitterId,
      stage: approvalStage(expense.status, expense.submitter.role),
      approverId: expense.approverId,
    });
    if (!permission.ok) {
      if (permission.reason === 'SELF') throw new HttpError(403, 'You cannot waive your own expense violation');
      throw new HttpError(404, 'Violation not found');
    }
    if (violation.severity === 'BLOCK') throw new HttpError(409, 'Blocking violations cannot be waived');
    const waivedAt = new Date();
    const data = { waivedAt, waivedById: actorId, waiverReason: reason };
    const { count } = await tx.policyViolation.updateMany({
      where: { id: violation.id, organizationId: orgId, waivedAt: null },
      data,
    });
    if (!count) throw new HttpError(409, 'This violation was already waived or is no longer current');
    await audit(tx, {
      orgId,
      actorId,
      action: 'expense.violation_waived',
      entityType: 'Expense',
      entityId: expense.id,
      after: { violationId: violation.id, policyName: violation.policyName, severity: violation.severity, reason },
      ip: clientIp(req),
    });
    return { id: violation.id, ...data };
  });
  res.json(waiver);
}));
