import { Router } from 'express';
import prisma from '@repo/db';
import type { Prisma } from '@repo/db';
import {
  ACCOUNT_IMPORT_MAX_ROWS,
  AccountCodeSchema,
  CreateAccountSchema,
  ImportAccountsSchema,
  UpdateAccountSchema,
} from '@repo/validators';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';
import { audit, clientIp } from '../../audit';
import { parseCsv } from '../../csv';

export const accounts = Router();

type Db = Prisma.TransactionClient | typeof prisma;

const view = (a: {
  id: string;
  code: string;
  name: string;
  description: string | null;
  parentId: string | null;
  active: boolean;
  _count?: { expenses: number };
}) => ({
  id: a.id,
  code: a.code,
  name: a.name,
  description: a.description,
  parentId: a.parentId,
  active: a.active,
  expenseCount: a._count?.expenses ?? 0,
});
const withCount = { _count: { select: { expenses: true } } } as const;

/** Throws if `parentId` is not in this organisation, or if making it the parent would create a loop. */
async function assertValidParent(db: Db, organizationId: string, parentId: string, accountId: string | null) {
  const parent = await db.glAccount.findFirst({ where: { id: parentId, organizationId } });
  if (!parent) throw new HttpError(400, 'That parent account was not found in your organisation');
  if (!accountId) return;
  let current: string | null = parentId;
  for (let hops = 0; current && hops < 1000; hops++) {
    if (current === accountId) throw new HttpError(400, 'An account cannot sit under itself or its own sub-accounts');
    const row: { parentId: string | null } | null = await db.glAccount.findFirst({
      where: { id: current, organizationId },
      select: { parentId: true },
    });
    current = row?.parentId ?? null;
  }
}

// Everyone in the organisation can read the chart (employees pick an account on their expenses).
accounts.get(
  '/corp/accounts',
  requireOrg,
  wrap(async (req, res) => {
    const onlyActive = req.query.active === 'true';
    const rows = await prisma.glAccount.findMany({
      where: { organizationId: req.ctx.orgId, ...(onlyActive ? { active: true } : {}) },
      include: withCount,
      orderBy: { code: 'asc' },
    });
    res.json(rows.map(view));
  }),
);

accounts.post(
  '/corp/accounts',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{ code: string; name: string; description?: string | null; parentId?: string | null }>(
      CreateAccountSchema,
      req.body,
    );
    const orgId = req.ctx.orgId!;
    const created = await prisma.$transaction(async (tx) => {
      if (await tx.glAccount.findUnique({ where: { organizationId_code: { organizationId: orgId, code: body.code } } })) {
        throw new HttpError(409, `The code ${body.code} is already used`);
      }
      if (body.parentId) await assertValidParent(tx, orgId, body.parentId, null);
      const a = await tx.glAccount.create({
        data: { organizationId: orgId, code: body.code, name: body.name, description: body.description ?? null, parentId: body.parentId ?? null },
        include: withCount,
      });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'account.created',
        entityType: 'GlAccount',
        entityId: a.id,
        after: { code: a.code, name: a.name, parentId: a.parentId },
        ip: clientIp(req),
      });
      return a;
    });
    res.status(201).json(view(created));
  }),
);

accounts.patch(
  '/corp/accounts/:id',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const body = parse<{
      code?: string;
      name?: string;
      description?: string | null;
      parentId?: string | null;
      active?: boolean;
    }>(UpdateAccountSchema, req.body);
    const orgId = req.ctx.orgId!;
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.glAccount.findFirst({ where: { id: req.params.id, organizationId: orgId } });
      if (!before) throw new HttpError(404, 'Account not found');
      if (body.code && body.code !== before.code) {
        // Changing the code of an account that expenses already use would silently change old records' meaning.
        const used = await tx.expense.count({ where: { glAccountId: before.id } });
        if (used > 0) throw new HttpError(409, 'This account is already used by expenses. Its code cannot change; add a new account instead.');
        if (await tx.glAccount.findUnique({ where: { organizationId_code: { organizationId: orgId, code: body.code } } })) {
          throw new HttpError(409, `The code ${body.code} is already used`);
        }
      }
      if (body.parentId) await assertValidParent(tx, orgId, body.parentId, before.id);
      const a = await tx.glAccount.update({ where: { id: before.id }, data: body, include: withCount });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'account.updated',
        entityType: 'GlAccount',
        entityId: before.id,
        before: { code: before.code, name: before.name, description: before.description, parentId: before.parentId, active: before.active },
        after: { code: a.code, name: a.name, description: a.description, parentId: a.parentId, active: a.active },
        ip: clientIp(req),
      });
      return a;
    });
    res.json(view(updated));
  }),
);

// Only an account that nothing uses can be deleted. A used one is deactivated (PATCH active:false) so history keeps its meaning.
accounts.delete(
  '/corp/accounts/:id',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const orgId = req.ctx.orgId!;
    await prisma.$transaction(async (tx) => {
      const a = await tx.glAccount.findFirst({ where: { id: req.params.id, organizationId: orgId } });
      if (!a) throw new HttpError(404, 'Account not found');
      if ((await tx.expense.count({ where: { glAccountId: a.id } })) > 0) {
        throw new HttpError(409, 'This account is used by expenses, so it cannot be deleted. Deactivate it instead.');
      }
      await tx.glAccount.delete({ where: { id: a.id } });
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'account.deleted',
        entityType: 'GlAccount',
        entityId: a.id,
        before: { code: a.code, name: a.name },
        ip: clientIp(req),
      });
    });
    res.status(204).end();
  }),
);

// ── CSV import ──────────────────────────────────────────────────────────────
// Columns: code, name, description (optional), parentCode (optional). All or nothing: if any row has a problem,
// nothing is saved and every problem is listed with its line number, so the file can be fixed and re-sent.
accounts.post(
  '/corp/accounts/import',
  requireOrg,
  requireRole('FINANCE_ADMIN'),
  wrap(async (req, res) => {
    const { csv } = parse<{ csv: string }>(ImportAccountsSchema, req.body);
    const orgId = req.ctx.orgId!;

    let table: string[][];
    try {
      table = parseCsv(csv);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    table = table.filter((r) => r.some((c) => c.trim() !== ''));
    if (table.length < 2) throw new HttpError(400, 'The file needs a header row (code,name,description,parentCode) and at least one account');
    const header = table[0].map((h) => h.trim().toLowerCase());
    const col = (name: string) => header.indexOf(name);
    if (col('code') < 0 || col('name') < 0) throw new HttpError(400, 'The header row must include "code" and "name"');
    const dataRows = table.slice(1);
    if (dataRows.length > ACCOUNT_IMPORT_MAX_ROWS) throw new HttpError(400, `At most ${ACCOUNT_IMPORT_MAX_ROWS} accounts can be imported at once`);

    const existing = await prisma.glAccount.findMany({ where: { organizationId: orgId }, select: { id: true, code: true } });
    const existingByCode = new Map(existing.map((a) => [a.code, a.id]));
    const problems: { line: number; message: string }[] = [];
    const rows: { line: number; code: string; name: string; description: string | null; parentCode: string | null }[] = [];
    const seen = new Set<string>();

    dataRows.forEach((r, i) => {
      const line = i + 2;
      const cell = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? '').trim() : '');
      const code = AccountCodeSchema.safeParse(cell('code'));
      if (!code.success) return problems.push({ line, message: code.error.issues[0].message });
      const name = cell('name');
      if (name.length < 2 || name.length > 120) return problems.push({ line, message: 'Name must be 2 to 120 characters' });
      const description = cell('description');
      if (description.length > 300) return problems.push({ line, message: 'Description is longer than 300 characters' });
      if (seen.has(code.data)) return problems.push({ line, message: `The code ${code.data} appears twice in the file` });
      if (existingByCode.has(code.data)) return problems.push({ line, message: `The code ${code.data} already exists` });
      seen.add(code.data);
      const parentRaw = cell('parentcode');
      let parentCode: string | null = null;
      if (parentRaw) {
        const p = AccountCodeSchema.safeParse(parentRaw);
        if (!p.success) return problems.push({ line, message: 'Parent code is not a valid code' });
        parentCode = p.data;
        if (parentCode === code.data) return problems.push({ line, message: 'An account cannot be its own parent' });
      }
      rows.push({ line, code: code.data, name, description: description || null, parentCode });
    });

    // Parents must exist (already, or in this file), and the tree must not loop.
    const inFile = new Set(rows.map((r) => r.code));
    for (const r of rows) {
      if (r.parentCode && !inFile.has(r.parentCode) && !existingByCode.has(r.parentCode)) {
        problems.push({ line: r.line, message: `Parent code ${r.parentCode} does not exist` });
      }
    }
    const parentOf = new Map(rows.map((r) => [r.code, r.parentCode]));
    for (const r of rows) {
      let cur = r.parentCode;
      for (let hops = 0; cur && hops <= rows.length; hops++) {
        if (cur === r.code) {
          problems.push({ line: r.line, message: 'The parent codes form a loop' });
          break;
        }
        cur = parentOf.get(cur) ?? null;
      }
    }
    if (problems.length > 0) {
      problems.sort((a, b) => a.line - b.line);
      return res.status(400).json({ message: `${problems.length} problem(s) found. Nothing was imported.`, problems });
    }

    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += 100) {
        await tx.glAccount.createMany({
          data: rows.slice(i, i + 100).map((row) => ({
            organizationId: orgId, code: row.code, name: row.name, description: row.description,
          })),
        });
      }
      const inserted = await tx.glAccount.findMany({
        where: { organizationId: orgId, code: { in: rows.map((row) => row.code) } },
        select: { id: true, code: true },
      });
      const created = new Map(inserted.map((row) => [row.code, row.id]));
      const children = new Map<string, string[]>();
      for (const r of rows) {
        if (!r.parentCode) continue;
        const parentId = created.get(r.parentCode) ?? existingByCode.get(r.parentCode)!;
        const childIds = children.get(parentId) ?? [];
        childIds.push(created.get(r.code)!);
        children.set(parentId, childIds);
      }
      for (const [parentId, ids] of children) {
        await tx.glAccount.updateMany({ where: { organizationId: orgId, id: { in: ids } }, data: { parentId } });
      }
      await audit(tx, {
        orgId,
        actorId: req.ctx.memberId,
        action: 'accounts.imported',
        entityType: 'GlAccount',
        entityId: 'import',
        after: { count: rows.length },
        ip: clientIp(req),
      });
    }, { timeout: 30_000 }).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
        throw new HttpError(409, 'An account code was added during this import. Refresh and check the codes. Nothing was imported.');
      }
      throw error;
    });
    res.status(201).json({ created: rows.length });
  }),
);
