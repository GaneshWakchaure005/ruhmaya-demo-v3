import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { minute } from '../src/booking/index.js';
import { Access } from '../src/ruhmaya/access.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { createRuhmayaIntakeForm } from '../src/ruhmaya/intake-form.js';
import { Records } from '../src/ruhmaya/records.js';
import { Submissions } from '../src/ruhmaya/submissions.js';
import type { IntakeForm } from '../src/ruhmaya/submissions.js';
import { iso, memoryStore, schedule, setup, start } from './fixtures/booking.js';

const retention = { days: 10, ownerDeletion: true };
const owner = { kind: 'staff', id: 'owner', role: 'owner' } as const;

function intakeBody(form: IntakeForm = createRuhmayaIntakeForm('clarity')) {
  const answers: Record<string, unknown> = {};
  for (const question of form.questions) {
    if (!question.required) continue;
    switch (question.type) {
      case 'choice': answers[question.id] = question.options[0]; break;
      case 'multi_choice': answers[question.id] = question.options.slice(0, question.minSelections ?? 1); break;
      case 'rating': answers[question.id] = 5; break;
      case 'boolean': answers[question.id] = true; break;
      default: answers[question.id] = 'Example response';
    }
  }
  if ('contact' in answers) answers.contact = 'name@example.com';
  return { serviceId: form.serviceId, formVersion: form.version, consent: true, answers };
}

async function fixture(t: TestContext) {
  const client = { kind: 'client', id: randomUUID() } as const;
  const other = { kind: 'client', id: randomUUID() } as const;
  const store = memoryStore();
  const { dependencies } = await setup(store);
  const app = await createRuhmayaApp({
    env: {
      BRAINER_MODE: 'memory',
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({ intakeRetention: retention }),
    },
    clients: {
      actions: ['booking:read', 'booking:change'],
      async authenticate(req) {
        const clientId = req.get('x-fixture-client');
        return [client, other].find(principal => principal.id === clientId);
      },
    },
    booking: {
      store, calendar: dependencies.calendar, gateway: dependencies.gateway, now: dependencies.now,
      policy: { ...dependencies.policy, notices: undefined, reminderBeforeMinutes: [1440, 60] },
      online: () => true, clientEmail: async () => 'signed-in@example.com', worker: false,
    },
    features(host) {
      // Supply the Stage 1 Progress terms when testing against the legacy catalogue.
      const get = host.catalogue.get.bind(host.catalogue);
      t.mock.method(host.catalogue, 'get', async (id: Parameters<typeof get>[0]) => {
        const service = await get(id);
        if (!service.schedulingEligible && (id === 'progress' || id === 'progress-online')) {
          return { ...service, durationMinutes: 45, sessionCount: 1, intakeRequired: true, schedulingEligible: true };
        }
        return service;
      });
      return [];
    },
  });
  const operations = app.booking;
  assert(operations);
  await operations.booking.setSchedule(owner, schedule);
  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await app.close();
  });
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  function post(path: string, body: unknown, principal?: typeof client) {
    return fetch(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(principal && { 'x-fixture-client': principal.id }) },
      body: JSON.stringify(body),
    });
  }
  return { ...operations, store, post, client, other, submissions: app.services.submissions };
}

test('form title is Client Onboarding Form and version is v3 with verbatim body copy', () => {
  const { serviceId, version, title, ...body } = createRuhmayaIntakeForm('clarity');
  assert.deepEqual({ serviceId, version, title }, { serviceId: 'clarity', version: 'v3', title: 'Client Onboarding Form' });
  assert.equal(body.questions[3].label, '4. Contact Number / Email');
  // Appendix A.14 identifies the existing body as the verbatim 20-question text.
  assert.equal(createHash('sha256').update(JSON.stringify(body)).digest('hex'),
    '1b62768348b43fff192b3955ff2e6445e74a39b2d2034fdad0616a1f7e067bc5');
});

test('v1 and v2 submissions still load in the staff view after the upgrade to v3', async () => {
  const records = new Records();
  const access = new Access(records);
  const form = createRuhmayaIntakeForm('clarity');
  const legacyForm: IntakeForm = { serviceId: 'clarity', version: 'v1', consent: form.consent, questions: [
    { id: 'purpose', label: 'Purpose', type: 'text', maxLength: 100, required: true },
  ] };
  const policy = { intakeRetention: retention, intakeForms: [legacyForm] };
  const submissions = new Submissions(records, access, policy, () => undefined);
  const first = await submissions.acceptIntake(intakeBody(legacyForm));
  const secondForm = { ...form, version: 'v2', title: 'Client Intake Form' };
  policy.intakeForms = [secondForm];
  const second = await submissions.acceptIntake(intakeBody(secondForm));
  policy.intakeForms = [form];
  const v1 = await submissions.readForStaff(owner, 'intake', first.intakeId);
  const v2 = await submissions.readForStaff(owner, 'intake', second.intakeId);
  assert.equal(submissions.form('clarity').version, 'v3');
  assert.equal(v1.formVersion, 'v1');
  assert.equal(v1.answers.purpose, 'Example response');
  assert.equal(v2.formVersion, 'v2');
  assert.equal(v2.answers.rating_emotional_wellbeing, 5);
});

test('Client Onboarding Form validates contact, selections, ratings and the acknowledgement', async t => {
  const { post, submissions } = await fixture(t);
  const submit = (answers: Record<string, unknown>) => {
    const input = intakeBody();
    return post('/api/public/intake', { ...input, answers: { ...input.answers, ...answers } });
  };

  await t.test('contact accepts Indian and international numbers and emails, storing only trimmed input', async () => {
    for (const contact of ['9185140062', '+91 91851 40062', '091851-40062', '919185140062',
      '+44 (7911) 123456', '+447911123456', 'name@example.com']) {
      const response = await submit({ contact: ` ${contact} ` });
      assert.equal(response.status, 201);
      const { intakeId } = await response.json();
      assert.equal((await submissions.readForStaff(owner, 'intake', intakeId)).answers.contact, contact);
    }
  });

  await t.test('contact rejects invalid values with "Please enter a valid mobile number or email."', async () => {
    for (const contact of ['12345678', '98765', 'abc', '5123456789', 'a@@example.com', 'a@example',
      'a'.repeat(243) + '@example.com', '+1234567', '+1234567890123456', '', 9185140062]) {
      const response = await submit({ contact });
      assert.equal(response.status, 400);
      assert.deepEqual((await response.json()).error.issues, [{
        path: 'answers.contact', code: 'invalid_contact', message: 'Please enter a valid mobile number or email.',
      }]);
    }
  });

  await t.test('more than three choices on Q7, Q9 or Q10 is rejected with a field error', async () => {
    const form = createRuhmayaIntakeForm('clarity');
    for (const field of ['frequent_emotions', 'session_goals', 'barriers']) {
      const question = form.questions.find(question => question.id === field);
      assert(question?.type === 'multi_choice');
      const response = await submit({ [field]: question.options.slice(0, 4) });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.issues[0].path, `answers.${field}`);
    }
  });

  await t.test('ratings outside 1–10 fail, Q12 is optional, and one acknowledgement is required', async () => {
    for (const rating of [0, 11, 5.5]) {
      const response = await submit({ rating_emotional_wellbeing: rating });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.issues[0].path, 'answers.rating_emotional_wellbeing');
    }
    assert.equal((await submit({})).status, 201);
    assert.equal((await submit({ additional_notes: '' })).status, 201);
    const input = intakeBody();
    delete input.answers.full_name;
    const missingAnswer = await post('/api/public/intake', input);
    assert.equal(missingAnswer.status, 400);
    assert.equal((await missingAnswer.json()).error.issues[0].path, 'answers.full_name');
    const missingConsent = await post('/api/public/intake', { ...intakeBody(), consent: false });
    assert.equal(missingConsent.status, 400);
    assert.equal((await missingConsent.json()).error.issues[0].path, 'consent');
  });
});

test('booking and payment work with the Client Onboarding Form pending', async t => {
  const f = await fixture(t);
  const create = (offset: number, serviceId = 'clarity', intakeId?: string) => f.booking.create(f.client, {
    requestKey: randomUUID(), serviceId, starts: [start + offset * minute], intakeId,
  });
  const attach = (purchaseId: string, payload: unknown, principal = f.client) =>
    f.post(`/api/booking/purchases/${purchaseId}/intake`, payload, principal);
  const receipt = ({ intakeId, receiptToken }: { intakeId: string; receiptToken: string }) => ({ intakeId, receiptToken });

  await t.test('Progress booking is created without a form and shows onboardingFormPending', async () => {
    const result = await create(60, 'progress');
    assert.equal(result.onboardingFormPending, true);
    assert.equal(result.nextAction, 'checkout');
    assert.equal((await f.store.get('purchases', result.purchaseId))?.intakeId, undefined);
  });
  await t.test('owner can confirm a booking whose form is still pending', async () => {
    const result = await create(120);
    const { purchaseId } = result;
    const attempt = await f.payments.checkout(f.client, purchaseId, { amountMinor: result.payment.amountMinor, currency: 'INR' });
    assert.equal((await f.booking.result(f.client, purchaseId)).nextAction, 'resume_checkout');

    // Settle the payment without scheduling auto-confirmation so the owner resolves it explicitly.
    await f.store.transaction(async data => {
      const purchase = await data.get('purchases', purchaseId);
      const payment = await data.get('payments', attempt.attemptId);
      assert(purchase && payment);
      await data.put('payments', { ...payment, status: 'successful', refundedMinor: 0 });
      await data.put('purchases', { ...purchase, paidAttemptId: payment._id });
    });
    await f.booking.resolve(owner, purchaseId, [start + 120 * minute]);
    const confirmed = await f.booking.result(f.client, purchaseId);
    assert.equal(confirmed.sessions[0].status, 'confirmed');
    assert.equal(confirmed.onboardingFormPending, true);
    assert.equal(confirmed.nextAction, 'fill_onboarding_form');
    const notices = await f.store.find('email', { 'booking.purchaseId': purchaseId });
    for (const kind of ['confirmation', 'reminder']) {
      const notice = notices.find(notice => notice.booking?.kind === kind);
      assert(notice);
      assert.equal(notice.to, 'signed-in@example.com');
      assert.match(notice.text, /Please fill your Client Onboarding Form/);
    }

    const anonymized = receipt(await f.submissions.acceptIntake(intakeBody()));
    assert.equal((await attach(purchaseId, { ...anonymized, extra: true })).status, 400);
    assert.equal((await attach(purchaseId, { ...anonymized, receiptToken: 'a'.repeat(63) })).status, 400);
    const invalid = await attach(purchaseId, { ...anonymized, receiptToken: '0'.repeat(64) });
    assert.equal(invalid.status, 422);
    assert.equal((await invalid.json()).error.code, 'accepted_intake_required');
    const attached = await attach(purchaseId, anonymized);
    assert.equal(attached.status, 204);
    assert.equal((await f.booking.result(f.client, purchaseId)).nextAction, 'view_appointment');
    assert.equal((await f.booking.staff(owner, purchaseId)).onboardingFormPending, false);
  });

  await t.test('another client cannot attach a form to someone else’s purchase (403)', async () => {
    const { purchaseId } = await create(180);
    const intake = receipt(await f.submissions.acceptIntake(intakeBody(), f.other));
    assert.equal((await attach(purchaseId, intake, f.other)).status, 403);
    assert.equal((await attach(purchaseId, intake)).status, 422);
  });

  await t.test('attach form after booking, same form twice is a no-op, and a second different form is rejected', async () => {
    const { purchaseId } = await create(240, 'progress');
    const anonymousClarity = receipt(await f.submissions.acceptIntake(intakeBody()));
    assert.equal((await attach(purchaseId, anonymousClarity)).status, 422);
    const intake = receipt(await f.submissions.acceptIntake(intakeBody(), f.client));
    const otherIntake = receipt(await f.submissions.acceptIntake(intakeBody(), f.client));
    const results = await Promise.all([attach(purchaseId, intake), attach(purchaseId, otherIntake)]);
    assert.deepEqual(results.map(response => response.status).sort(), [204, 409]);
    const index = results.findIndex(response => response.status === 204);
    const winner = [intake, otherIntake][index];
    assert.equal((await results[1 - index].json()).error.code, 'intake_already_attached');
    assert.equal((await attach(purchaseId, winner)).status, 204);
    assert.equal((await f.store.get('purchases', purchaseId))?.intakeId, winner.intakeId);
  });

  await t.test('client with a form on file is not asked again for any programme', async () => {
    const progress = await create(300, 'progress');
    assert.equal(progress.onboardingFormPending, false);
    assert.equal((await f.store.get('purchases', progress.purchaseId))?.intakeId, undefined);
    const { intakeId } = await f.submissions.acceptIntake(intakeBody(), f.client);
    const withIntake = await create(330, 'progress', intakeId);
    assert.equal((await f.store.get('purchases', withIntake.purchaseId))?.intakeId, intakeId);
  });

  await t.test('cancelled purchases reject attachments', async () => {
    const result = await create(24 * 60);
    await f.booking.cancel(f.client, result.sessions[0].sessionId);
    const intake = receipt(await f.submissions.acceptIntake(intakeBody(), f.client));
    assert.equal((await attach(result.purchaseId, intake)).status, 409);
  });
});
