import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'crypto';
import prisma from '@repo/db';
import { claimBatch, processPending, runNow } from '../src/pipeline/worker';

// The queue is the InboundMessage table. These tests use stand-in handlers, so no channel, person or AI is involved.
describe('the message queue worker', () => {
  const stamp = randomBytes(4).toString('hex');
  const made: string[] = [];
  let seq = 0;

  // The queue compares "runAfter" (stamped by this machine's clock) with the database's now(). A computer whose clock runs
  // a little ahead of the database would make a message created a moment ago "not due yet", so the tests mark messages as
  // due a few seconds ago instead of relying on the two clocks agreeing.
  const DUE = () => new Date(Date.now() - 10_000);

  const add = async (over: Record<string, unknown> = {}) => {
    const row = await prisma.inboundMessage.create({
      data: {
        channel: 'CONSOLE',
        providerMessageId: `w-${stamp}-${++seq}`,
        externalIdHash: `hash-${stamp}`,
        externalIdMasked: '••••0000',
        runAfter: DUE(),
        ...over,
      } as never,
    });
    made.push(row.id);
    return row;
  };
  const get = (id: string) => prisma.inboundMessage.findUniqueOrThrow({ where: { id } });
  /** Only look at this file's own messages, so leftovers elsewhere never matter. */
  const mine = (ids: string[]) => ids.filter((i) => made.includes(i));
  const drain = async () => {
    // Take any messages that were waiting before the test (from other tests) out of the way.
    await prisma.inboundMessage.updateMany({ where: { status: 'RECEIVED', id: { notIn: made }, providerMessageId: { startsWith: 'w-' } }, data: { status: 'DONE' } });
  };

  before(async () => {
    process.env.ENABLE_DEV_SIMULATOR = 'true'; // these tests use simulator messages
    await drain();
  });
  after(async () => {
    await prisma.inboundMessage.deleteMany({ where: { id: { in: made } } });
    await prisma.$disconnect();
  });

  it('takes the oldest waiting messages first and marks them as being processed', async () => {
    const a = await add();
    const b = await add();
    const c = await add();
    const ids = mine(await claimBatch(50));
    assert.deepEqual(ids, [a.id, b.id, c.id]);
    for (const id of ids) {
      const row = await get(id);
      assert.equal(row.status, 'PROCESSING');
      assert.equal(row.attempts, 1);
      assert.ok(row.claimedAt);
    }
    await prisma.inboundMessage.updateMany({ where: { id: { in: ids } }, data: { status: 'DONE' } });
  });

  it('two workers never take the same message', async () => {
    const rows = await Promise.all([add(), add(), add(), add(), add(), add()]);
    const [x, y] = await Promise.all([claimBatch(3), claimBatch(3)]);
    const taken = [...mine(x), ...mine(y)];
    assert.equal(new Set(taken).size, taken.length, 'no message was taken twice');
    assert.equal(taken.length, rows.length);
    await prisma.inboundMessage.updateMany({ where: { id: { in: taken } }, data: { status: 'DONE' } });
  });

  it('a successful message ends as DONE', async () => {
    const m = await add();
    let seen: string | null = null;
    await processPending(async (id) => {
      if (id === m.id) seen = id;
    }, 50);
    assert.equal(seen, m.id);
    const row = await get(m.id);
    assert.equal(row.status, 'DONE');
    assert.ok(row.processedAt);
  });

  it('a failing message is retried later, then given up on with an apology saved', async () => {
    const m = await add();
    const boom = async (id: string) => {
      if (id === m.id) throw new TypeError('provider exploded');
    };

    await processPending(boom, 50);
    let row = await get(m.id);
    assert.equal(row.status, 'RECEIVED', 'back in the queue');
    assert.equal(row.attempts, 1);
    assert.equal(row.lastError, 'TypeError', 'only the kind of error is kept, never message contents');
    assert.ok(row.runAfter > new Date(), 'not tried again straight away');

    assert.ok(!mine(await claimBatch(50)).includes(m.id), 'not picked up before its time');

    await prisma.inboundMessage.update({ where: { id: m.id }, data: { runAfter: DUE() } });
    await processPending(boom, 50);
    row = await get(m.id);
    assert.equal(row.attempts, 2);
    assert.equal(row.status, 'RECEIVED');

    await prisma.inboundMessage.update({ where: { id: m.id }, data: { runAfter: DUE() } });
    await processPending(boom, 50);
    row = await get(m.id);
    assert.equal(row.status, 'FAILED', 'three attempts, then it stops');
    assert.equal(row.attempts, 3);
    assert.match((row.replies as string[])[0], /something went wrong/i);
    assert.ok(!mine(await claimBatch(50)).includes(m.id), 'a failed message is not taken again');
  });

  it('a message stuck in PROCESSING (a crashed worker) is taken again, a fresh one is not', async () => {
    const stuck = await add({ status: 'PROCESSING', attempts: 1, claimedAt: new Date(Date.now() - 10 * 60 * 1000) });
    const fresh = await add({ status: 'PROCESSING', attempts: 1, claimedAt: new Date() });
    const taken = mine(await claimBatch(50));
    assert.ok(taken.includes(stuck.id));
    assert.ok(!taken.includes(fresh.id));
    assert.equal((await get(stuck.id)).attempts, 2);
    await prisma.inboundMessage.updateMany({ where: { id: { in: [stuck.id, fresh.id] } }, data: { status: 'DONE' } });
  });

  it('runNow runs just the one waiting message, and does nothing for one that is already taken', async () => {
    const a = await add();
    const b = await add();
    const ran: string[] = [];
    await runNow(a.id, async (id) => void ran.push(id));
    assert.deepEqual(ran, [a.id]);
    assert.equal((await get(a.id)).status, 'DONE');
    assert.equal((await get(b.id)).status, 'RECEIVED', 'the other message was left alone');
    await runNow(a.id, async (id) => void ran.push(id));
    assert.deepEqual(ran, [a.id], 'already done: not run twice');
    await prisma.inboundMessage.update({ where: { id: b.id }, data: { status: 'DONE' } });
  });

  it('the same provider message id can only be stored once', async () => {
    const first = await add();
    await assert.rejects(
      prisma.inboundMessage.create({
        data: { channel: 'CONSOLE', providerMessageId: first.providerMessageId, externalIdHash: 'x', externalIdMasked: '••••0000' },
      }),
      /Unique constraint/,
    );
    await prisma.inboundMessage.update({ where: { id: first.id }, data: { status: 'DONE' } });
  });
});
