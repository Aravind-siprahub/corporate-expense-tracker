import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { startApp, type Ctx, type TestUser } from './helpers';
import { audit } from '../src/audit';
import { computeAuditHash } from '../src/auditChain';
import { runRetention } from '../src/retention';
import { EncryptedStorage, LocalDiskStorage, createStorage } from '../src/storage';

const jpeg = (marker: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from(marker, 'utf8')]);
const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const daysAgo = (n: number) => {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const GSTIN = '27AAPFU0939F1ZV'; // a checksum-valid test GSTIN

async function upload(baseUrl: string, token: string, buf: Buffer, name = 'r.jpg') {
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(buf)], { type: 'image/jpeg' }), name);
  const res = await fetch(`${baseUrl}/corp/receipts`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: fd });
  return { status: res.status, body: (await res.json()) as any };
}

describe('Phase 14: duplicates, retention, audit chain, file access', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser, otherAdmin: TestUser, otherEmp: TestUser;
  const stamp = randomBytes(4).toString('hex');

  before(async () => {
    process.env.AI_PROVIDER = 'fake';
    t = await startApp();
    [fin, mgr, emp, emp2, otherAdmin, otherEmp] = await Promise.all(['Fin', 'Mgr', 'Emp', 'Emp2', 'OtherAdmin', 'OtherEmp'].map((n) => t.register(n)));
    await t.createOrg(fin, 'Phase14 Org');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE');
    await t.createOrg(otherAdmin, 'Phase14 Other Org');
    await t.addMember(otherAdmin, otherEmp, 'EMPLOYEE');
  });
  after(async () => t.close());

  const manual = async (u: TestUser, over: Record<string, unknown> = {}) => {
    const r = await t.call('POST', '/corp/expenses', u.token, {
      merchant: 'Shop',
      expenseDate: daysAgo(1),
      amountMinor: 100000,
      paymentMethod: 'UPI',
      businessPurpose: 'Office supplies',
      ...over,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const submitted = async (u: TestUser, over: Record<string, unknown> = {}) => {
    const e = await manual(u, over);
    const s = await t.call('POST', `/corp/expenses/${e.id}/submit`, u.token);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    return e;
  };

  describe('duplicate detection', () => {
    it('tells you when you upload the same file again, and only counts other people’s uploads', async () => {
      const bytes = jpeg(`dup-file-${stamp}`);
      const first = await upload(t.baseUrl, emp.token, bytes);
      assert.equal(first.status, 201);
      assert.equal(first.body.duplicate, undefined, 'a first upload is not a duplicate');
      const created = await t.call('POST', '/corp/expenses/from-receipt', emp.token, { receiptId: first.body.id });
      assert.equal(created.status, 201, JSON.stringify(created.body));

      const again = await upload(t.baseUrl, emp.token, bytes);
      assert.equal(again.body.duplicate.mine.length, 1);
      assert.equal(again.body.duplicate.mine[0].expense.id, created.body.id);
      assert.equal(again.body.duplicate.othersCount, 0);

      const colleague = await upload(t.baseUrl, emp2.token, bytes);
      assert.deepEqual(colleague.body.duplicate.mine, [], 'no details about someone else’s receipt');
      assert.equal(colleague.body.duplicate.othersCount, 1);
    });

    it('flags the same supplier invoice, shows it to people who can see both, and only counts it for others', async () => {
      const a = await submitted(emp, { merchant: 'Shop A', supplierGstin: GSTIN, invoiceNumber: `INV-${stamp}`, amountMinor: 111100 });
      const b = await submitted(emp2, { merchant: 'Shop B', supplierGstin: GSTIN, invoiceNumber: `INV-${stamp}`, amountMinor: 222200 });

      const asFinance = await t.call('GET', `/corp/expenses/${b.id}`, fin.token);
      assert.equal(asFinance.body.duplicates.items.length, 1);
      assert.equal(asFinance.body.duplicates.items[0].reason, 'SAME_INVOICE');
      assert.equal(asFinance.body.duplicates.items[0].expenseId, a.id);

      const asOwner = await t.call('GET', `/corp/expenses/${b.id}`, emp2.token);
      assert.deepEqual(asOwner.body.duplicates.items, []);
      assert.equal(asOwner.body.duplicates.hiddenCount, 1, 'counted, but the colleague’s details stay private');

      const asManager = await t.call('GET', `/corp/expenses/${a.id}`, mgr.token);
      assert.equal(asManager.body.duplicates.hiddenCount, 1, 'the manager sees emp, not emp2');
    });

    it('flags the same merchant, amount and date, but not drafts or different amounts', async () => {
      const a = await submitted(emp, { merchant: `Cafe ${stamp}`, amountMinor: 55500 });
      await manual(emp, { merchant: `Cafe ${stamp}`, amountMinor: 55500 }); // a draft: not a live claim
      const c = await submitted(emp, { merchant: `Cafe ${stamp}`, amountMinor: 55500 });
      await submitted(emp, { merchant: `Cafe ${stamp}`, amountMinor: 66600 });
      const r = await t.call('GET', `/corp/expenses/${c.id}`, emp.token);
      assert.deepEqual(r.body.duplicates.items.map((x: any) => [x.reason, x.expenseId, x.sameSubmitter]), [['SAME_DETAILS', a.id, true]]);
    });
  });

  describe('retention', () => {
    it('only a finance admin can read or change it, and values are checked', async () => {
      assert.equal((await t.call('GET', '/corp/organization/retention', emp.token)).status, 403);
      assert.equal((await t.call('PATCH', '/corp/organization/retention', mgr.token, { receiptRetentionDays: 90 })).status, 403);
      assert.equal((await t.call('PATCH', '/corp/organization/retention', fin.token, { receiptRetentionDays: 10 })).status, 400);
      assert.equal((await t.call('PATCH', '/corp/organization/retention', fin.token, { receiptRetentionDays: 99999 })).status, 400);
      assert.equal((await t.call('PATCH', '/corp/organization/retention', fin.token, { somethingElse: 1 })).status, 400);
      const start = await t.call('GET', '/corp/organization/retention', fin.token);
      assert.equal(start.body.receiptRetentionDays, null, 'nothing is assumed: empty until the company chooses');
      assert.equal(start.body.chatRetentionDays, null);
    });

    it('removes old finished receipt files and leaves everything else alone', async () => {
      const mk = async (marker: string) => (await upload(t.baseUrl, emp.token, jpeg(`${marker}-${stamp}`))).body.id as string;
      const orphan = await mk('orphan'); // never attached to an expense
      const live = await mk('live'); // attached to an expense still waiting
      const done = await mk('done'); // attached to a finished expense
      const fresh = await mk('fresh'); // never attached, but new
      const liveExp = (await t.call('POST', '/corp/expenses/from-receipt', emp.token, { receiptId: live })).body;
      const doneExp = (await t.call('POST', '/corp/expenses/from-receipt', emp.token, { receiptId: done })).body;
      await t.prisma.expense.update({ where: { id: doneExp.id }, data: { status: 'REJECTED' } });
      const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
      await t.prisma.receipt.updateMany({ where: { id: { in: [orphan, live, done] } }, data: { createdAt: old } });

      assert.equal((await t.call('PATCH', '/corp/organization/retention', fin.token, { receiptRetentionDays: 90 })).status, 200);
      const dry = await runRetention({ dryRun: true });
      assert.ok(dry.receiptFilesRemoved >= 2);
      assert.ok(await t.prisma.receipt.findFirst({ where: { id: orphan, fileDeletedAt: null } }), 'a dry run changes nothing');

      const summary = await runRetention();
      assert.ok(summary.receiptFilesRemoved >= 2);
      const row = (id: string) => t.prisma.receipt.findUnique({ where: { id } });
      assert.ok((await row(orphan)).fileDeletedAt, 'old and never used: removed');
      assert.ok((await row(done)).fileDeletedAt, 'old and its expense is finished: removed');
      assert.equal((await row(live)).fileDeletedAt, null, 'its expense is still open: kept');
      assert.equal((await row(fresh)).fileDeletedAt, null, 'not old enough: kept');
      assert.equal((await row(done)).sha256.length, 64, 'the record stays');

      assert.equal((await t.call('GET', `/corp/receipts/${done}/file`, emp.token)).status, 410);
      assert.equal((await t.call('GET', `/corp/receipts/${live}/file`, emp.token)).status, 200);
      assert.equal((await t.call('GET', `/corp/receipts/${done}/extraction`, emp.token)).body.fileRemoved, true);
      assert.equal((await t.call('POST', `/corp/receipts/${done}/extract`, emp.token)).status, 410);
      assert.ok(await t.prisma.auditLog.findFirst({ where: { action: 'receipt.purged', entityId: done } }), 'removal is recorded');
      assert.ok(liveExp.id);
    });

    it('clears old chat message text but keeps the record, and does nothing when no period is set', async () => {
      const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
      const mine = await t.prisma.inboundMessage.create({
        data: { channel: 'CONSOLE', providerMessageId: `ret-${stamp}`, externalIdHash: `h-${stamp}`, externalIdMasked: '••••0000', organizationId: fin.orgId, memberId: emp.memberId, text: 'Spent Rs 450 on a taxi', status: 'DONE', createdAt: old },
      });
      await runRetention();
      assert.equal((await t.prisma.inboundMessage.findUnique({ where: { id: mine.id } })).text, 'Spent Rs 450 on a taxi', 'no chat period set: untouched');
      await t.call('PATCH', '/corp/organization/retention', fin.token, { chatRetentionDays: 30 });
      await runRetention();
      const after = await t.prisma.inboundMessage.findUnique({ where: { id: mine.id } });
      assert.equal(after.text, null);
      assert.equal(after.status, 'DONE');
      await t.prisma.inboundMessage.delete({ where: { id: mine.id } });
    });

    it('turning retention off again keeps everything', async () => {
      const r = await t.call('PATCH', '/corp/organization/retention', fin.token, { receiptRetentionDays: null, chatRetentionDays: null });
      assert.deepEqual([r.body.receiptRetentionDays, r.body.chatRetentionDays], [null, null]);
      const changes = await t.prisma.auditLog.count({ where: { organizationId: fin.orgId, action: 'organization.retention_changed' } });
      assert.ok(changes >= 3, 'every change is recorded');
    });
  });

  describe('audit chain and file access', () => {
    it('stays in one unbroken line even when many entries are written at the same time', async () => {
      await Promise.all(Array.from({ length: 12 }, (_, i) => audit(t.prisma, { orgId: fin.orgId!, actorId: fin.memberId, action: 'test.parallel', entityType: 'Test', entityId: `p${i}`, after: { i } })));
      const rows = await t.prisma.auditLog.findMany({ where: { organizationId: fin.orgId, hash: { not: null } }, orderBy: { seq: 'asc' }, select: { prevHash: true, hash: true } });
      assert.ok(rows.length >= 12);
      assert.equal(new Set(rows.map((r: any) => r.prevHash)).size, rows.length, 'no two entries share a predecessor (no forks)');
      const v = await t.call('GET', '/corp/audit/verify', fin.token);
      assert.equal(v.status, 200);
      assert.equal(v.body.ok, true, JSON.stringify(v.body));
      assert.ok(v.body.entriesChecked >= rows.length);
    });

    it('finds a change made to the history, and only finance can run the check', async () => {
      assert.equal((await t.call('GET', '/corp/audit/verify', emp.token)).status, 403);
      // The database refuses edits to the log, so the check is shown a doctored copy of one entry's text instead.
      const row = await t.prisma.auditLog.findFirst({ where: { organizationId: fin.orgId, action: 'test.parallel' } });
      const genuine = computeAuditHash(row.prevHash, row);
      assert.equal(genuine, row.hash, 'the stored hash matches the stored content');
      assert.notEqual(computeAuditHash(row.prevHash, { ...row, after: { i: 999 } }), row.hash);
      await assert.rejects(t.prisma.$executeRawUnsafe(`UPDATE "AuditLog" SET "action" = 'x' WHERE id = '${row.id}'`));
      assert.equal((await t.prisma.auditLog.findUnique({ where: { id: row.id } })).action, 'test.parallel', 'the database refused the edit');
    });

    it('records who looked at a receipt, once per person per ten minutes', async () => {
      const id = (await upload(t.baseUrl, emp.token, jpeg(`view-${stamp}`))).body.id;
      for (let i = 0; i < 3; i++) assert.equal((await t.call('GET', `/corp/receipts/${id}/file`, emp.token)).status, 200);
      assert.equal(await t.prisma.auditLog.count({ where: { action: 'receipt.viewed', entityId: id, actorId: emp.memberId } }), 1);
      const res = await fetch(`${t.baseUrl}/corp/receipts/${id}/file`, { headers: { authorization: `Bearer ${emp.token}` } });
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    });
  });

  describe('organisation isolation', () => {
    it('duplicates are only looked for inside the same organisation, and nothing leaks across', async () => {
      const inv = `ISO-${stamp}`;
      await submitted(emp, { merchant: 'Iso Shop', supplierGstin: GSTIN, invoiceNumber: inv, amountMinor: 77700 });
      const theirs = await submitted(otherEmp, { merchant: 'Iso Shop', supplierGstin: GSTIN, invoiceNumber: inv, amountMinor: 77700 });
      const r = await t.call('GET', `/corp/expenses/${theirs.id}`, otherEmp.token);
      assert.deepEqual(r.body.duplicates, { hiddenCount: 0, items: [] });
      const bytes = jpeg(`iso-file-${stamp}`);
      const mine = await upload(t.baseUrl, emp.token, bytes);
      await t.call('POST', '/corp/expenses/from-receipt', emp.token, { receiptId: mine.body.id });
      const other = await upload(t.baseUrl, otherEmp.token, bytes);
      assert.equal(other.body.duplicate, undefined, 'the same file in another company is not a duplicate');
    });

    it('retention settings and the retention job only touch the organisation they belong to', async () => {
      assert.equal((await t.call('PATCH', '/corp/organization/retention', otherAdmin.token, { receiptRetentionDays: 365 })).status, 200);
      assert.equal((await t.call('GET', '/corp/organization/retention', fin.token)).body.receiptRetentionDays, null, 'this company’s setting is unchanged');
      const rec = (await upload(t.baseUrl, emp.token, jpeg(`iso-keep-${stamp}`))).body.id;
      await t.prisma.receipt.update({ where: { id: rec }, data: { createdAt: new Date(Date.now() - 800 * 24 * 60 * 60 * 1000) } });
      await runRetention();
      assert.equal((await t.prisma.receipt.findUnique({ where: { id: rec } })).fileDeletedAt, null, 'another company’s period never removes this company’s files');
      await t.call('PATCH', '/corp/organization/retention', otherAdmin.token, { receiptRetentionDays: null });
    });

    it('a receipt or the audit check from another company is not reachable', async () => {
      const id = (await upload(t.baseUrl, emp.token, jpeg(`iso-view-${stamp}`))).body.id;
      assert.equal((await t.call('GET', `/corp/receipts/${id}/file`, otherEmp.token)).status, 404);
      assert.equal((await t.call('GET', `/corp/receipts/${id}/extraction`, otherAdmin.token)).status, 404);
      const mineCount = (await t.call('GET', '/corp/audit/verify', fin.token)).body.entriesChecked;
      const theirCount = (await t.call('GET', '/corp/audit/verify', otherAdmin.token)).body.entriesChecked;
      assert.ok(mineCount > theirCount, 'each company only checks its own history');
    });
  });

  describe('secure storage', () => {
    it('encrypted files cannot be read from the storage folder, but read back normally', async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'rcp-'));
      const inner = new LocalDiskStorage(dir);
      const key = { id: 1, key: randomBytes(32) };
      const s = new EncryptedStorage(inner, [key]);
      const plain = jpeg('SECRET MERCHANT NAME 12345');
      await s.put('org/one.jpg', plain);
      const onDisk = readFileSync(path.join(dir, 'org', readdirSync(path.join(dir, 'org'))[0]));
      assert.ok(!onDisk.includes(Buffer.from('SECRET MERCHANT')), 'unreadable on disk');
      assert.deepEqual(await s.getBuffer('org/one.jpg'), plain);
      assert.ok(statSync(dir).isDirectory());
      await s.delete('org/one.jpg');
      await assert.rejects(s.getBuffer('org/one.jpg'));
    });
    it('chooses the driver from settings, and in production refuses to run without an encryption key', () => {
      assert.throws(() => createStorage({ STORAGE_DRIVER: 'ftp' }), /Unknown STORAGE_DRIVER/);
      assert.throws(() => createStorage({ STORAGE_DRIVER: 's3' }), /S3_\*/);
      assert.throws(() => createStorage({ NODE_ENV: 'production' }), /RECEIPT_ENCRYPTION_KEY is required/);
      assert.ok(createStorage({ NODE_ENV: 'production', RECEIPT_ENCRYPTION_KEY: randomBytes(32).toString('base64') }) instanceof EncryptedStorage);
      assert.ok(!(createStorage({}) instanceof EncryptedStorage), 'development without a key stores plainly');
    });
  });
});
