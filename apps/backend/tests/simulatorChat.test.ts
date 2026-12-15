// The in-app TEST chat: a WhatsApp-style conversation driven through the app's own API by a signed-in person, using the
// SAME pipeline as WhatsApp (ingest, queue, processMessage, expense services, policies, approvals).
//
// ALL OF THIS IS SIMULATED. Nothing here goes to Meta (no network call is made at all) and nothing here is a real
// WhatsApp message. Logins come from the real register endpoint (no minted tokens).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Ctx, type TestUser } from './helpers';
import { fixedPng, imagePdf, png, receiptJson } from './simFixtures';

type Msg = { id: string; direction: 'IN' | 'OUT'; kind: string; text?: string; buttons?: { id: string; title: string }[]; rows?: { id: string; title: string }[]; simulated: boolean };

describe('the in-app test chat (simulated; same pipeline as WhatsApp)', () => {
  let t: Ctx;
  let fin: TestUser, mgr: TestUser, emp: TestUser, emp2: TestUser, other: TestUser;
  const realFetch = globalThis.fetch;

  const chat = async (u: TestUser) => (await t.call('GET', '/corp/simulator/messages', u.token)).body.messages as Msg[];
  /** Send something from the test chat and return only what the system said back in answer. */
  const say = async (u: TestUser, body: Record<string, unknown>) => {
    const before = (await chat(u)).length;
    const r = await t.call('POST', '/corp/simulator/send', u.token, body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body.messages as Msg[]).slice(before).filter((m) => m.direction === 'OUT');
  };
  const tap = (u: TestUser, id: string, title = 'x') => say(u, { reply: { id, title } });
  const photo = (u: TestUser, bytes: Buffer, name = 'receipt.png') => say(u, { fileBase64: bytes.toString('base64'), filename: name, mimeType: 'image/png' });
  const card = (out: Msg[]) => out.find((m) => m.kind === 'buttons')!;
  const expenseOf = (u: TestUser) => t.prisma.expense.findFirst({ where: { submitterId: u.memberId }, orderBy: { createdAt: 'desc' } });
  const clearRules = async () => {
    for (const p of (await t.call('GET', '/corp/policies', fin.token)).body.filter((x: any) => x.active)) await t.call('PATCH', `/corp/policies/${p.id}`, fin.token, { active: false });
  };

  before(async () => {
    process.env.ENABLE_DEV_SIMULATOR = 'true';
    process.env.AI_PROVIDER = 'fake';
    // Any attempt to reach the network (Meta or anything else) fails the test: this chat must stay inside the app.
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, init);
      throw new Error(`The simulator test refuses any network call: ${url}`);
    }) as typeof fetch;
    t = await startApp();
    [fin, mgr, emp, emp2, other] = await Promise.all(['SFin', 'SMgr', 'SEmp', 'SEmp2', 'SOther'].map((x) => t.register(x)));
    await t.createOrg(fin, 'Sim Co');
    await t.addMember(fin, mgr, 'MANAGER');
    await t.addMember(fin, emp, 'EMPLOYEE', mgr.memberId);
    await t.addMember(fin, emp2, 'EMPLOYEE', mgr.memberId);
    await t.createOrg(other, 'Other Sim Co');
    await t.call('POST', '/corp/accounts', fin.token, { code: '6200', name: 'Meals & Entertainment', description: 'Restaurants, lunch, dinner' });
    await clearRules();
  });
  after(async () => {
    globalThis.fetch = realFetch;
    const orgs = [fin.orgId, other.orgId];
    await t.prisma.simulatedMessage.deleteMany({ where: { organizationId: { in: orgs } } });
    await t.prisma.inboundMessage.deleteMany({ where: { organizationId: { in: orgs } } });
    await t.prisma.conversationState.deleteMany({ where: { organizationId: { in: orgs } } });
    delete process.env.ENABLE_DEV_SIMULATOR;
    await t.close();
  });

  it('is off (404) unless the development simulator is enabled', async () => {
    process.env.ENABLE_DEV_SIMULATOR = 'false';
    try {
      assert.equal((await t.call('GET', '/corp/simulator/messages', emp.token)).status, 404);
      assert.equal((await t.call('POST', '/corp/simulator/send', emp.token, { text: 'hi' })).status, 404);
      assert.equal((await t.call('GET', '/corp/simulator/status', emp.token)).body.enabled, false);
    } finally {
      process.env.ENABLE_DEV_SIMULATOR = 'true';
    }
    assert.equal((await t.call('GET', '/corp/simulator/status', emp.token)).body.enabled, true);
    assert.equal((await t.call('GET', '/corp/simulator/messages', null as any)).status, 401, 'it needs a normal login');
  });

  it('a receipt photo is acknowledged, then shown as a card with Confirm, Edit and Cancel, all labelled as test messages', async () => {
    const out = await photo(emp, png(receiptJson({ merchant: 'ABC Restaurant', amountMinor: 84000, invoice: 'INV-1042', tax: 4000 })));
    assert.equal(out[0].text, 'Receipt received. Extracting your expense details...');
    const c = card(out);
    assert.match(c.text!, /ABC Restaurant/);
    assert.match(c.text!, /₹840\.00/);
    assert.deepEqual(c.buttons!.map((b) => b.title), ['Confirm expense', 'Edit details', 'Cancel']);
    assert.ok(out.every((m) => m.simulated === true), 'every message is marked simulated');
    const r = await t.call('GET', '/corp/simulator/messages', emp.token);
    assert.match(r.body.label, /TEST MESSAGE.*not sent through WhatsApp/);
    // the same expense is on the dashboard as a draft waiting for confirmation
    const e = await expenseOf(emp);
    assert.equal(e.status, 'NEEDS_CONFIRMATION');
    assert.equal(e.merchant, 'ABC Restaurant');
    assert.equal(e.sourceChannel, 'CONSOLE');
  });

  it('Edit details lets the person pick a field and correct it, and the dashboard follows', async () => {
    const e = await expenseOf(emp);
    const list = (await tap(emp, `ed:${e.id}`)).find((m) => m.kind === 'list')!;
    assert.ok(list.rows!.some((r) => r.id === `ef:amount:${e.id}`));
    await tap(emp, `ef:amount:${e.id}`, 'Amount');
    const out = await say(emp, { text: '520' });
    assert.match(card(out).text!, /₹520\.00/);
    assert.equal((await t.call('GET', `/corp/expenses/${e.id}`, emp.token)).body.amountMinor, 52000);
  });

  it('Confirm submits it for approval, and the manager sees it on the dashboard and in their own test chat', async () => {
    await chat(mgr); // the manager opens their test chat (this links their test chat id)
    const e = await expenseOf(emp);
    const out = await tap(emp, `cf:${e.id}`, 'Confirm expense');
    assert.match(out[0].text!, /Expense submitted successfully/);
    const row = await t.prisma.expense.findUnique({ where: { id: e.id } });
    assert.equal(row.status, 'PENDING_MANAGER_APPROVAL');
    assert.equal(row.approverId, mgr.memberId);
    const queue = (await t.call('GET', '/corp/approvals', mgr.token)).body;
    assert.ok(JSON.stringify(queue).includes(e.id), 'the approver queue shows it');
    const mgrChat = await chat(mgr);
    assert.ok(mgrChat.some((m) => m.direction === 'OUT' && /ABC Restaurant|approval/i.test(m.text ?? '')), 'the manager was told, in their test chat');
  });

  it('the manager approves in the app and the employee is notified in the test chat, recorded as a simulated test message', async () => {
    const e = await expenseOf(emp);
    const before = (await chat(emp)).length;
    const r = await t.call('POST', `/corp/approvals/${e.id}/decision`, mgr.token, { decision: 'APPROVED' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await new Promise((x) => setTimeout(x, 2500));
    const got = (await chat(emp)).slice(before).filter((m) => m.direction === 'OUT');
    assert.equal(got.length, 1, 'exactly one notice');
    assert.match(got[0].text!, /Expense approved/);
    const rows = await t.prisma.auditLog.findMany({ where: { organizationId: fin.orgId, action: 'expense.notified', entityId: e.id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].after.channel, 'CONSOLE');
    assert.equal(rows[0].after.outcome, 'simulated_test_message');
    assert.match(rows[0].after.note, /NOT sent through WhatsApp/);
    assert.notEqual(rows[0].after.outcome, 'accepted_by_provider', 'a simulated message is never reported as provider delivery');
  });

  it('rejection and clarification reach the employee, and "Update details" sends the answer back', async () => {
    await photo(emp, png(receiptJson({ merchant: 'Reject Cafe', amountMinor: 18000 })));
    const r = await expenseOf(emp);
    await tap(emp, `cf:${r.id}`);
    let from = (await chat(emp)).length;
    await t.call('POST', `/corp/approvals/${r.id}/decision`, mgr.token, { decision: 'REJECTED', comment: 'Not a business expense' });
    await new Promise((x) => setTimeout(x, 2500));
    const rej = (await chat(emp)).slice(from).filter((m) => m.direction === 'OUT');
    assert.match(rej[0].text!, /Expense rejected[\s\S]*Reason: Not a business expense/);

    await photo(emp, png(receiptJson({ merchant: 'Clarify Cafe', amountMinor: 19000 })));
    const c = await expenseOf(emp);
    await tap(emp, `cf:${c.id}`);
    from = (await chat(emp)).length;
    await t.call('POST', `/corp/approvals/${c.id}/decision`, mgr.token, { decision: 'NEEDS_CLARIFICATION', comment: 'What was the purpose?' });
    await new Promise((x) => setTimeout(x, 2500));
    const q = (await chat(emp)).slice(from).find((m) => m.kind === 'buttons')!;
    assert.match(q.text!, /Question: What was the purpose\?/);
    assert.deepEqual(q.buttons!.map((b) => b.title), ['Update details']);
    await tap(emp, `ed:${c.id}`);
    await tap(emp, `ef:purpose:${c.id}`);
    const done = await say(emp, { text: 'Client visit in Chennai' });
    assert.match(done[0].text!, /sent back to the approver/);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: c.id } })).status, 'PENDING_MANAGER_APPROVAL');
  });

  it('Cancel asks first, and only the confirmed cancel discards the draft', async () => {
    await photo(emp, png(receiptJson({ merchant: 'Cancel Cafe', amountMinor: 12000 })));
    const e = await expenseOf(emp);
    const ask = (await tap(emp, `ca:${e.id}`)).find((m) => m.kind === 'buttons')!;
    assert.ok(ask.buttons!.some((b) => b.id === `xc:${e.id}`));
    assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } }))?.status, 'NEEDS_CONFIRMATION', 'asking does not cancel');
    await tap(emp, `xc:${e.id}`);
    assert.equal(await t.prisma.expense.findUnique({ where: { id: e.id } }), null);
  });

  it('a valid scanned PDF passes the whole pipeline', async () => {
    const out = await say(emp, { fileBase64: (await imagePdf(receiptJson({ merchant: 'Scan Cafe', amountMinor: 25500 }))).toString('base64'), filename: 'scan.pdf', mimeType: 'application/pdf' });
    assert.match(card(out).text!, /Scan Cafe/);
    assert.match(card(out).text!, /₹255\.00/);
    await tap(emp, `ca:${(await expenseOf(emp)).id}`);
    await tap(emp, `xc:${(await expenseOf(emp)).id}`);
  });

  it('a real-sized receipt photo (hundreds of KB) is accepted, not refused as "too large"', async () => {
    const big = Buffer.concat([png(receiptJson({ merchant: 'Big Photo Cafe', amountMinor: 31000 })), Buffer.alloc(400_000, 1)]);
    const out = await photo(emp, big, 'big.png');
    assert.match(card(out).text!, /Big Photo Cafe/);
    await tap(emp, `ca:${(await expenseOf(emp)).id}`);
    await tap(emp, `xc:${(await expenseOf(emp)).id}`);
  });

  it('a duplicate receipt gets a warning, and an unreadable one gets a helpful answer without losing the file', async () => {
    const bytes = fixedPng(receiptJson({ merchant: 'Dup Cafe', amountMinor: 77700, invoice: 'D-1' }));
    await photo(emp, bytes);
    const second = await photo(emp, bytes);
    assert.match(card(second).text!, /looks like an expense you already have/);
    for (const x of await t.prisma.expense.findMany({ where: { submitterId: emp.memberId, merchant: 'Dup Cafe' } })) await t.call('DELETE', `/corp/expenses/${x.id}`, emp.token);

    const expensesBefore = await t.prisma.expense.count({ where: { submitterId: emp.memberId } });
    const receiptsBefore = await t.prisma.receipt.count({ where: { uploaderId: emp.memberId } });
    const blurry = await photo(emp, png('BLURRY'));
    assert.match(blurry.at(-1)!.text!, /clearer photo/);
    assert.equal(await t.prisma.expense.count({ where: { submitterId: emp.memberId } }), expensesBefore, 'no expense from an unreadable receipt');
    assert.equal(await t.prisma.receipt.count({ where: { uploaderId: emp.memberId } }), receiptsBefore + 1, 'the receipt is saved');
  });

  it('company policy is applied: a blocking rule stops submission and says why; fixing the amount lets it through', async () => {
    await clearRules();
    await t.call('POST', '/corp/policies', fin.token, { name: 'Cap 300', type: 'PER_EXPENSE_LIMIT', params: { maxAmountMinor: 30000 }, severity: 'BLOCK' });
    await photo(emp, png(receiptJson({ merchant: 'Delta Taxi', amountMinor: 45000, code: '6100' })));
    const d = await expenseOf(emp);
    const blocked = await tap(emp, `cf:${d.id}`);
    assert.match(blocked[0].text!, /cannot be submitted because it does not meet the company expense policy/);
    assert.equal((await t.prisma.expense.findUnique({ where: { id: d.id } })).status, 'NEEDS_CONFIRMATION');
    await tap(emp, `ed:${d.id}`);
    await tap(emp, `ef:amount:${d.id}`);
    await say(emp, { text: '250' });
    assert.match((await tap(emp, `cf:${d.id}`))[0].text!, /Expense submitted successfully/);
    await clearRules();
  });

  it('each person sees only their own chat, and a button cannot act on someone else\'s expense or another company\'s', async () => {
    await photo(emp, png(receiptJson({ merchant: 'Private Cafe', amountMinor: 9900 })));
    const e = await expenseOf(emp);
    assert.ok(!JSON.stringify(await chat(emp2)).includes('Private Cafe'));
    assert.ok(!JSON.stringify(await chat(other)).includes('Private Cafe'));
    for (const stranger of [emp2, other]) {
      await tap(stranger, `cf:${e.id}`);
      assert.equal((await t.prisma.expense.findUnique({ where: { id: e.id } })).status, 'NEEDS_CONFIRMATION', 'nobody else can confirm it');
    }
    await tap(emp, `ca:${e.id}`);
    await tap(emp, `xc:${e.id}`);
  });

  it('reset clears the person\'s test chat only', async () => {
    assert.ok((await chat(emp)).length > 0);
    const keep = (await chat(emp2)).length;
    const r = await t.call('POST', '/corp/simulator/reset', emp.token);
    assert.deepEqual(r.body.messages, []);
    assert.equal((await chat(emp)).length, 0);
    assert.equal((await chat(emp2)).length, keep);
  });
});
