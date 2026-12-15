import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import prisma from '@repo/db';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
    /** Machine-readable reason, e.g. SESSION_EXPIRED, so clients can react correctly. */
    public code?: string,
  ) {
    super(message);
  }
}

type Handler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

/** Express 4 does not catch async errors; forward them to the error handler. */
export const wrap =
  (fn: Handler): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

type SafeParse = {
  safeParse: (x: unknown) => {
    success: boolean;
    data?: unknown;
    error?: { issues: { path: (string | number)[]; message: string }[] };
  };
};

/** Validate input with a shared Zod schema; throws a 400 with readable messages. */
export function parse<T>(schema: SafeParse, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error?.issues ?? [];
    throw new HttpError(
      400,
      issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') ||
        'Invalid input',
    );
  }
  return r.data as T;
}

// ── Auth ────────────────────────────────────────────────────────────────────

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET === 'change-me') {
  throw new Error('JWT_SECRET is not set. Add a long random value to .env');
}

export const signToken = (userId: string) =>
  jwt.sign({}, JWT_SECRET, { subject: userId, expiresIn: '30d' });

export type OrgRole = 'EMPLOYEE' | 'MANAGER' | 'FINANCE_ADMIN';

export interface Ctx {
  userId: string;
  /** Set by requireOrg, always from the database membership, never from request input. */
  orgId?: string;
  memberId?: string;
  role?: OrgRole;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      ctx: Ctx;
    }
  }
}

const DAY = 24 * 60 * 60;

export const requireAuth = wrap(async (req, res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    throw new HttpError(401, 'Please log in again', undefined, 'SESSION_EXPIRED');
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const userId = typeof payload === 'object' ? payload.sub : undefined;
    if (!userId) throw new Error('no subject');
    req.ctx = { userId };
    // Sliding session: an active user gets a fresh 30-day token about once a day,
    // so they are only logged out after 30 days of not using the app.
    const iat = typeof payload === 'object' ? payload.iat : undefined;
    if (iat && Date.now() / 1000 - iat > DAY) res.setHeader('x-refresh-token', signToken(userId));
  } catch (e) {
    const expired = e instanceof jwt.TokenExpiredError;
    console.warn(`[auth] 401 ${req.method} ${req.path}: ${expired ? 'token expired' : 'token invalid'}`);
    throw new HttpError(
      401,
      expired ? 'Your session expired. Please log in again.' : 'Please log in again',
      undefined,
      'SESSION_EXPIRED',
    );
  }
  next();
});

/** Auth + the caller must be an active member of an organisation. Every corporate route uses this. */
export const requireOrg = wrap(async (req, res, next) => {
  await new Promise<void>((resolve, reject) =>
    requireAuth(req, res, (err?: unknown) => (err ? reject(err) : resolve())),
  );
  const m = await prisma.orgMember.findFirst({
    where: { userId: req.ctx.userId, active: true },
  });
  if (!m) throw new HttpError(403, 'You are not part of an organisation yet');
  req.ctx.orgId = m.organizationId;
  req.ctx.memberId = m.id;
  req.ctx.role = m.role;
  next();
});

/** Deny by default: the caller's role must be one of the listed roles. Use after requireOrg. */
export const requireRole = (...roles: OrgRole[]) =>
  wrap(async (req, _res, next) => {
    if (!req.ctx.role || !roles.includes(req.ctx.role)) {
      throw new HttpError(403, 'You do not have permission to do this');
    }
    next();
  });

// ── Helpers ─────────────────────────────────────────────────────────────────

export const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);

/** "2026-11" → [2026-11-01, 2026-12-01) */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
}

export function previousMonth(month: string) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const currentMonth = () => new Date().toISOString().slice(0, 7);
