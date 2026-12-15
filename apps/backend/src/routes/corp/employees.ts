import { Router } from 'express';
import { randomBytes } from 'crypto';
import rateLimit from 'express-rate-limit';
import prisma from '@repo/db';
import { AcceptInviteSchema, InviteSchema, UpdateEmployeeSchema } from '@repo/validators';
import { HttpError, parse, requireAuth, requireOrg, requireRole, wrap, type OrgRole } from '../../lib';
import { WEB_URL, sendMail } from '../../mail';
import { inviteEmail } from '../../emailTemplates';
import { codeMatches, formatCode, hashCode, makeCode } from '../../codes';
import { audit, clientIp } from '../../audit';
import { assertNotLastFinanceAdmin, assertValidManager, visibleMemberIds } from '../../rbac';

export const employees = Router();

const acceptLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true });
const MAX_CODE_TRIES = 5;
const INVITE_DAYS = 7;

const userSelect = { select: { name: true, email: true } } as const;

const memberView = (m: {
  id: string;
  role: OrgRole;
  managerId: string | null;
  departmentId: string | null;
  employeeCode: string | null;
  active: boolean;
  user: { name: string; email: string };
}) => ({
  id: m.id,
  name: m.user.name,
  email: m.user.email,
  role: m.role,
  managerId: m.managerId,
  departmentId: m.departmentId,
  employeeCode: m.employeeCode,
  active: m.active,
});

// Managers see themselves and their direct reports; finance admins see everyone. Employees cannot list people.
employees.get(
  '/corp/employees',
  requireOrg,
  requireRole('MANAGER', 'FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const ids = await visibleMemberIds(req.ctx);
    const rows = await prisma.orgMember.findMany({
      where: { organizationId: req.ctx.orgId, ...(ids ? { id: { in: ids } } : {}) },
      include: { user: userSelect },
      orderBy: [{ active: 'desc' }, { joinedAt: 'asc' }],
    });
    res.json(rows.map(memberView));
  }),
);

// ── Invites ─────────────────────────────────────────────────────────────────
// A short code typed by the person plus a long link token. Both go in the email, and the finance admin also
// sees the code once. The code works only for the invited email, expires in 7 days, works once, and the invite
// locks after 5 wrong codes. Only a hash of the code is stored.

employees.post(
  '/corp/employees/invite',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{ email: string; role: OrgRole; managerId?: string | null }>(InviteSchema, req.body);
    const orgId = req.ctx.orgId!;
    const already = await prisma.orgMember.findFirst({
      where: { organizationId: orgId, active: true, user: { email: body.email } },
    });
    if (already) throw new HttpError(409, 'That person is already in your organisation');
    if (body.managerId) await assertValidManager(orgId, body.managerId, null);

    const code = makeCode();
    const invite = await prisma.$transaction(async (tx) => {
      // A new invite replaces any earlier open one for the same person, so only one code is ever valid.
      await tx.employeeInvite.updateMany({
        where: { organizationId: orgId, email: body.email, status: 'PENDING' },
        data: { status: 'REVOKED' },
      });
      const created = await tx.employeeInvite.create({
        data: {
          organizationId: orgId,
          email: body.email,
          role: body.role,
          managerId: body.managerId ?? null,
          invitedById: req.ctx.userId,
          token: randomBytes(24).toString('hex'),
          codeHash: hashCode(code),
          expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
        },
      });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'invite.created',
        entityType: 'EmployeeInvite',
        entityId: created.id,
        after: { email: body.email, role: body.role, managerId: body.managerId ?? null },
        ip: clientIp(req),
      });
      return created;
    });
    const [org, inviter] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
      prisma.user.findUniqueOrThrow({ where: { id: req.ctx.userId } }),
    ]);
    const joinLink = `${WEB_URL}/join?token=${invite.token}&email=${encodeURIComponent(body.email)}`;
    const mail = inviteEmail({
      inviter: inviter.name,
      organization: org.name,
      email: body.email,
      link: joinLink,
      code: formatCode(code),
    });
    const emailSent = await sendMail(body.email, mail.subject, mail.text, mail.html);
    // The code is returned once so the admin can pass it on if the email goes astray.
    res.status(201).json({
      id: invite.id,
      email: invite.email,
      role: invite.role,
      code: formatCode(code),
      expiresAt: invite.expiresAt,
      emailSent,
      joinLink,
    });
  }),
);

employees.get(
  '/corp/invites',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const invites = await prisma.employeeInvite.findMany({
      where: { organizationId: req.ctx.orgId, status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, email: true, role: true, managerId: true, expiresAt: true },
    });
    res.json(invites);
  }),
);

employees.delete(
  '/corp/invites/:id',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    await prisma.$transaction(async (tx) => {
      const r = await tx.employeeInvite.updateMany({
        where: { id: req.params.id, organizationId: orgId, status: 'PENDING' },
        data: { status: 'REVOKED' },
      });
      if (!r.count) throw new HttpError(404, 'Invite not found');
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'invite.revoked',
        entityType: 'EmployeeInvite',
        entityId: req.params.id,
        ip: clientIp(req),
      });
    });
    res.status(204).end();
  }),
);

employees.post(
  '/corp/invites/accept',
  requireAuth,
  acceptLimiter,
  wrap(async (req, res) => {
    const body = parse<{ token?: string; code?: string }>(AcceptInviteSchema, req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.ctx.userId } });

    let invite;
    if (body.token) {
      invite = await prisma.employeeInvite.findUnique({ where: { token: body.token } });
      if (!invite || invite.status !== 'PENDING' || invite.expiresAt < new Date()) {
        throw new HttpError(400, 'This invite is invalid or has expired');
      }
      if (user.email !== invite.email) {
        throw new HttpError(403, 'This invite was sent to a different email address');
      }
    } else {
      // Only invites sent to THIS account's email address can match the typed code.
      const open = await prisma.employeeInvite.findMany({
        where: { email: user.email, status: 'PENDING', expiresAt: { gt: new Date() }, codeHash: { not: null } },
        orderBy: { createdAt: 'desc' },
      });
      const usable = open.filter((i) => i.codeAttempts < MAX_CODE_TRIES);
      invite = usable.find((i) => codeMatches(body.code!, i.codeHash!));
      if (!invite) {
        // Same message for every failure, so nothing is revealed; a wrong try counts toward the lock.
        if (usable[0]) {
          await prisma.employeeInvite.update({ where: { id: usable[0].id }, data: { codeAttempts: { increment: 1 } } });
        }
        throw new HttpError(400, 'That code is not valid. Check it and your email address, or ask for a new invite.');
      }
    }
    const active = await prisma.orgMember.findFirst({ where: { userId: user.id, active: true } });
    if (active) throw new HttpError(409, 'You already belong to an organisation');

    // The manager chosen at invite time may have left since; fall back to no manager rather than fail.
    const manager = invite.managerId
      ? await prisma.orgMember.findFirst({
          where: { id: invite.managerId, organizationId: invite.organizationId, active: true },
        })
      : null;

    const member = await prisma.$transaction(async (tx) => {
      const m = await tx.orgMember.upsert({
        where: { organizationId_userId: { organizationId: invite.organizationId, userId: user.id } },
        create: {
          organizationId: invite.organizationId,
          userId: user.id,
          role: invite.role,
          managerId: manager?.id ?? null,
        },
        update: { active: true, role: invite.role, managerId: manager?.id ?? null },
      });
      await tx.employeeInvite.update({ where: { id: invite.id }, data: { status: 'ACCEPTED' } });
      await audit(tx, {
        orgId: invite.organizationId,
        actorId: m.id,
        action: 'invite.accepted',
        entityType: 'OrgMember',
        entityId: m.id,
        after: { role: m.role, managerId: m.managerId },
        ip: clientIp(req),
      });
      return m;
    });
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: invite.organizationId } });
    res.json({ id: org.id, name: org.name, role: member.role, memberId: member.id });
  }),
);

// ── Change a person: role, manager, code, active ────────────────────────────

employees.patch(
  '/corp/employees/:id',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{ role?: OrgRole; managerId?: string | null; departmentId?: string | null; employeeCode?: string | null; active?: boolean }>(
      UpdateEmployeeSchema,
      req.body,
    );
    const orgId = req.ctx.orgId!;
    const updated = await prisma.$transaction(async (tx) => {
      // Looked up inside this organisation only: an id from another organisation is simply "not found".
      const target = await tx.orgMember.findFirst({
        where: { id: req.params.id, organizationId: orgId },
        include: { user: userSelect },
      });
      if (!target) throw new HttpError(404, 'Employee not found');

      const losingFinanceRole = body.role !== undefined && body.role !== 'FINANCE_ADMIN';
      const deactivating = body.active === false && target.active;
      if (deactivating && target.id === req.ctx.memberId) {
        throw new HttpError(400, 'You cannot deactivate yourself');
      }
      if (target.role === 'FINANCE_ADMIN' && target.active && (losingFinanceRole || deactivating)) {
        await assertNotLastFinanceAdmin(orgId, target.id, tx);
      }
      if (body.managerId) await assertValidManager(orgId, body.managerId, target.id, tx);
      if (body.departmentId && !(await tx.department.findFirst({
        where: { id: body.departmentId, organizationId: orgId },
        select: { id: true },
      }))) throw new HttpError(404, 'Department not found');

      const after = await tx.orgMember.update({
        where: { id: target.id },
        data: {
          ...(body.role !== undefined ? { role: body.role } : {}),
          ...(body.managerId !== undefined ? { managerId: body.managerId } : {}),
          ...(body.departmentId !== undefined ? { departmentId: body.departmentId } : {}),
          ...(body.employeeCode !== undefined ? { employeeCode: body.employeeCode } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
        },
        include: { user: userSelect },
      });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'employee.updated',
        entityType: 'OrgMember',
        entityId: target.id,
        before: { role: target.role, managerId: target.managerId, departmentId: target.departmentId, employeeCode: target.employeeCode, active: target.active },
        after: { role: after.role, managerId: after.managerId, departmentId: after.departmentId, employeeCode: after.employeeCode, active: after.active },
        ip: clientIp(req),
      });
      return after;
    });
    res.json(memberView(updated));
  }),
);
