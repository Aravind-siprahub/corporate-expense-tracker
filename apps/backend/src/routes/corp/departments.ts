import { Router } from 'express';
import prisma, { Prisma } from '@repo/db';
import { CreateDepartmentSchema, UpdateDepartmentSchema } from '@repo/validators';
import { audit, clientIp } from '../../audit';
import { HttpError, parse, requireOrg, requireRole, wrap } from '../../lib';

export const departments = Router();
const path = '/corp/departments';
const finance = requireRole('FINANCE_ADMIN');
type Fields = { name: string; costCentre?: string | null };

function departmentError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') throw new HttpError(409, 'A department with this name already exists');
    if (error.code === 'P2025') throw new HttpError(404, 'Department not found');
  }
  throw error;
}

departments.get(path, requireOrg, finance, wrap(async (req, res) => {
  res.json(await prisma.department.findMany({
    where: { organizationId: req.ctx.orgId! },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  }));
}));

departments.post(path, requireOrg, finance, wrap(async (req, res) => {
  const body = parse<Fields>(CreateDepartmentSchema, req.body);
  const orgId = req.ctx.orgId!;
  const department = await prisma.$transaction(async (tx) => {
    const row = await tx.department.create({ data: { ...body, organizationId: orgId } });
    await audit(tx, {
      orgId, actorId: req.ctx.memberId, action: 'department.created', entityType: 'Department', entityId: row.id,
      after: { name: row.name, costCentre: row.costCentre }, ip: clientIp(req),
    });
    return row;
  }).catch(departmentError);
  res.status(201).json(department);
}));

departments.patch(`${path}/:id`, requireOrg, finance, wrap(async (req, res) => {
  const body = parse<Partial<Fields>>(UpdateDepartmentSchema, req.body);
  const orgId = req.ctx.orgId!;
  const department = await prisma.$transaction(async (tx) => {
    const row = await tx.department.update({ where: { id: req.params.id, organizationId: orgId }, data: body });
    await audit(tx, {
      orgId, actorId: req.ctx.memberId, action: 'department.updated', entityType: 'Department', entityId: row.id,
      after: { name: row.name, costCentre: row.costCentre }, ip: clientIp(req),
    });
    return row;
  }).catch(departmentError);
  res.json(department);
}));

departments.delete(`${path}/:id`, requireOrg, finance, wrap(async (req, res) => {
  const orgId = req.ctx.orgId!;
  await prisma.$transaction(async (tx) => {
    const row = await tx.department.delete({ where: { id: req.params.id, organizationId: orgId } });
    await audit(tx, {
      orgId, actorId: req.ctx.memberId, action: 'department.deleted', entityType: 'Department', entityId: row.id,
      before: { name: row.name, costCentre: row.costCentre }, ip: clientIp(req),
    });
  }).catch(departmentError);
  res.status(204).end();
}));
