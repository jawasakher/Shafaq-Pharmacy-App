import { randomBytes, randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '@prisma/client';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';

describe('Synthetic support tickets and incidents on the HTTP API', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sequence = 0;
  const users = new Set<string>();
  const pharmacies = new Set<string>();
  const customerRoot = '/api/v1/support/tickets';
  const adminRoot = '/api/v1/admin/support/tickets';
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => `Bearer ${token}`;
  const get = (path: string, token: string, query = {}) => http().get(path).set('Authorization', bearer(token)).query(query);
  const post = (path: string, token: string, data: object, key: string = randomUUID()) => http().post(path)
    .set('Authorization', bearer(token)).set('Idempotency-Key', key).send(data);
  const payload = (overrides: object = {}) => ({ category: 'GENERAL', subject: `SYNTHETIC subject ${randomUUID()}`,
    description: 'SYNTHETIC private issue message. No real patient information.', ...overrides });

  beforeEach(async () => {
    vi.stubEnv('SHAFAQ_OTP_HASH_SECRET', randomBytes(32).toString('hex'));
    const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(OTP_DELIVERY)
      .useClass(TestOtpDeliveryService).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
  });
  afterEach(async () => {
    try {
      // Scoped fixture cleanup only, after both global and Prisma isolated test DB checks.
      if (users.size) {
        const fixtureIds = [...users];
        await prisma.supportTicket.deleteMany({ where: { customerId: { in: fixtureIds } } });
        await prisma.order.deleteMany({ where: { customerId: { in: fixtureIds } } });
        await prisma.auditLog.deleteMany({ where: { actorId: { in: fixtureIds } } });
        await prisma.user.deleteMany({ where: { id: { in: fixtureIds } } });
      }
      if (pharmacies.size) await prisma.pharmacy.deleteMany({ where: { id: { in: [...pharmacies] } } });
    } finally {
      users.clear(); pharmacies.clear(); vi.unstubAllEnvs();
      await app?.close();
    }
  });
  async function identity(role: UserRole) {
    const user = await prisma.user.create({ data: {
      phone: `+998${Date.now().toString().slice(-8)}${String(++sequence).padStart(3,'0')}`, role,
    } });
    users.add(user.id);
    const token = role === 'CUSTOMER' ? (await app.get(AuthSessionService).createCustomerSession(user.id)).token
      : await createFixtureInternalToken(app, user.id);
    return { id: user.id, token };
  }
  async function orderFixture(customerId: string) {
    const pharmacy = await prisma.pharmacy.create({ data: { name: `SYNTHETIC support pharmacy ${randomUUID()}`,
      latitude: 35.5141, longitude: 35.7767, approvalStatus: 'APPROVED', operationalStatus: 'OPEN' } });
    pharmacies.add(pharmacy.id);
    return prisma.order.create({ data: { customerId, pharmacyId: pharmacy.id, status: 'PENDING', currencyUnit: 'NEW_LIRA',
      deliveryAddress: 'SYNTHETIC address', deliveryLatitude: 35.5200000, deliveryLongitude: 35.7800000,
      items: { create: { medicineName: 'SYNTHETIC request', quantity: 1 } }, assignments: { create: { pharmacyId: pharmacy.id, status: 'OFFERED' } } } });
  }
  async function createTicket(token: string, data = payload(), key: string = randomUUID()) {
    const created = await post(customerRoot, token, data, key).expect(201);
    expect(created.body.success).toBe(true);
    return created.body.data;
  }
  const detailPath = (id: string, admin = false) => `${admin ? adminRoot : customerRoot}/${id}`;
  const messagesPath = (id: string, admin = false) => `${detailPath(id, admin)}/messages`;
  const statusPath = (id: string) => `${detailPath(id, true)}/status`;
  const sortedStatuses = (responses: {status: number}[]) => responses.map(r => r.status).sort((a,b) => a-b);

  it('scopes customer data and order linking, restricts all roles, and exposes only admin queue metadata with MFA-protected audit access', async () => {
    const customer = await identity('CUSTOMER');
    const other = await identity('CUSTOMER');
    const admin = await identity('ADMIN');
    const owner = await identity('OWNER');
    const pharmacist = await identity('PHARMACIST');
    const driver = await identity('DRIVER');
    const order = await orderFixture(customer.id);
    const foreign = await orderFixture(other.id);
    const data = payload({ category: 'ORDER', orderId: order.id });
    const created = await createTicket(customer.token, data);
    expect(created).toMatchObject({ ...data, status: 'OPEN', version: 1, messages: [], id: expect.any(String), createdAt: expect.any(String), updatedAt: expect.any(String) });
    expect(created).not.toHaveProperty('customerId');
    expect(created).not.toHaveProperty('requestFingerprint');
    const id = created.id as string;
    await post(customerRoot, customer.token, payload({ category: 'ORDER', orderId: foreign.id })).expect(404);
    await post(customerRoot, customer.token, payload({ category: 'ORDER', orderId: randomUUID() })).expect(404);
    const otherTicket = await createTicket(other.token);
    const listing = (await get(customerRoot, customer.token).expect(200)).body.data;
    expect(listing.items.map((row: {id: string}) => row.id)).toEqual([id]);
    expect(listing.total).toBe(1);
    await get(detailPath(id), other.token).expect(404);
    await post(messagesPath(id), other.token, { message: 'SYNTHETIC foreign write', expectedVersion: 1 }).expect(404);
    await get(detailPath(otherTicket.id), customer.token).expect(404);
    expect((await get(detailPath(id), customer.token).expect(200)).body.data).toMatchObject({ id, ...data });
    await http().get(customerRoot).expect(401);
    await http().get(adminRoot).expect(401);
    for (const actor of [owner, pharmacist, driver, admin]) {
      await get(customerRoot, actor.token).expect(401);
      await post(customerRoot, actor.token, payload()).expect(401);
    }
    for (const actor of [owner, pharmacist, driver]) {
      await get(adminRoot, actor.token).expect(403);
      await get(detailPath(id, true), actor.token).expect(403);
      await post(messagesPath(id, true), actor.token, { message: 'SYNTHETIC unauthorized', expectedVersion: 1 }).expect(403);
      await post(statusPath(id), actor.token, { status: 'IN_REVIEW', expectedVersion: 1 }).expect(403);
    }
    await get(adminRoot, customer.token).expect(401);
    const pending = await app.get(AuthSessionService).createPreMfaSession(admin.id);
    await get(adminRoot, pending.token).expect(401);
    await get(detailPath(id, true), pending.token).expect(401);
    const queue = (await get(adminRoot, admin.token, { status: 'OPEN', limit: 50 }).expect(200)).body.data;
    const row = queue.items.find((item: {id: string}) => item.id === id);
    expect(row).toMatchObject({ id, category: 'ORDER', status: 'OPEN', version: 1 });
    expect(row).not.toHaveProperty('subject');
    expect(row).not.toHaveProperty('orderId');
    for (const field of ['description','messages','customerId','customer','requestFingerprint','idempotencyKey']) expect(row).not.toHaveProperty(field);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: 'SUPPORT_TICKET_VIEWED' } })).toBe(0);
    const detail = (await get(detailPath(id, true), admin.token).expect(200)).body.data;
    expect(detail).toMatchObject({ id, description: data.description, messages: [] });
    expect(detail).not.toHaveProperty('customerId');
    const views = await prisma.auditLog.findMany({ where: { entityId: id, action: 'SUPPORT_TICKET_VIEWED' } });
    expect(views).toHaveLength(1);
    expect(views[0].actorId).toBe(admin.id);
    expect(JSON.stringify(views[0].metadata)).not.toContain(data.description);
  });

  it('validates DTO inputs and pagination and deduplicates concurrent ticket submission without changing the linked order', async () => {
    const customer = await identity('CUSTOMER');
    const admin = await identity('ADMIN');
    const order = await orderFixture(customer.id);
    const data = payload({ category: 'PAYMENT', orderId: order.id });
    for (const invalid of [
      { ...data, category: 'REFUND' }, { ...data, subject: '' }, { ...data, description: '   ' },
      { ...data, subject: 'x'.repeat(1000) }, { ...data, description: 'x'.repeat(10000) },
      { ...data, orderId: 123 }, { ...data, customerId: customer.id }, { ...data, status: 'RESOLVED' },
    ]) await post(customerRoot, customer.token, invalid).expect(400);
    await http().post(customerRoot).set('Authorization', bearer(customer.token)).send(data).expect(400);
    await post(customerRoot, customer.token, data, 'bad key').expect(400);
    await post(customerRoot, customer.token, data, 'a'.repeat(129)).expect(400);
    for (const query of [{ page: 0 }, { page: '-1' }, { page: '1.5' }, { limit: 0 }, { limit: 51 }]) {
      await get(customerRoot, customer.token, query).expect(400);
      await get(adminRoot, admin.token, query).expect(400);
    }
    await get(adminRoot, admin.token, { status: 'CLOSED' }).expect(400);
    const key = randomUUID();
    const concurrent = await Promise.all([post(customerRoot, customer.token, data, key), post(customerRoot, customer.token, data, key)]);
    expect(sortedStatuses(concurrent)).toEqual([201,201]);
    const id = concurrent[0].body.data.id as string;
    expect(concurrent[1].body.data.id).toBe(id);
    expect(await prisma.supportTicket.count({ where: { customerId: customer.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: 'SUPPORT_TICKET_CREATED' } })).toBe(1);
    await post(customerRoot, customer.token, { ...data, subject: 'SYNTHETIC different payload' }, key).expect(409);
    await createTicket(customer.token, payload({ category: 'INCIDENT' }));
    const first = (await get(customerRoot, customer.token, { page: 1, limit: 1 }).expect(200)).body.data;
    const second = (await get(customerRoot, customer.token, { page: 2, limit: 1 }).expect(200)).body.data;
    expect(first).toMatchObject({ page: 1, limit: 1, total: 2 });
    expect(second).toMatchObject({ page: 2, limit: 1, total: 2 });
    expect(first.items[0].id).not.toBe(second.items[0].id);
    expect((await get(customerRoot, customer.token, { page: 1, limit: 1 }).expect(200)).body.data.items).toEqual(first.items);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toEqual(order);
    expect(await prisma.orderStateHistory.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: customer.id } })).toBe(0);
  });

  it('uses one version and mutation idempotency for messages/status; rejects stale, duplicate and resolved mutations, records non-sensitive audit', async () => {
    const customer = await identity('CUSTOMER');
    const admin = await identity('ADMIN');
    const order = await orderFixture(customer.id);
    const initial = await createTicket(customer.token, payload({ category: 'DELIVERY', orderId: order.id }));
    const id = initial.id as string;
    const start = { status: 'IN_REVIEW', expectedVersion: 1 };
    const badStatus = { status: 'RESOLVED', expectedVersion: 1 };
    await post(statusPath(id), admin.token, badStatus).expect(409);
    const keyStart = randomUUID();
    const started = (await post(statusPath(id), admin.token, start, keyStart).expect(201)).body.data;
    expect(started).toMatchObject({ status: 'IN_REVIEW', version: 2 });
    await post(statusPath(id), admin.token, { status: 'RESOLVED', expectedVersion: 2 }, keyStart).expect(409);
    const message = { message: 'SYNTHETIC customer support follow-up', expectedVersion: 2 };
    await http().post(messagesPath(id)).set('Authorization', bearer(customer.token)).send(message).expect(400);
    for (const bad of [{ ...message, message: '' }, { ...message, message: 'x'.repeat(10000) },
      { ...message, expectedVersion: -1 }, { ...message, expectedVersion: 1.5 }, { ...message, authorRole: 'ADMIN' }]) {
      await post(messagesPath(id), customer.token, bad).expect(400);
    }
    const keyMessage = randomUUID();
    const duplicate = await Promise.all([post(messagesPath(id), customer.token, message, keyMessage), post(messagesPath(id), customer.token, message, keyMessage)]);
    expect(sortedStatuses(duplicate)).toEqual([201,201]);
    expect(duplicate[0].body.data).toMatchObject({ version: 3, messages: [{ authorRole: 'CUSTOMER', message: message.message }] });
    expect(duplicate[1].body.data).toMatchObject({ version: 3, messages: [{ authorRole: 'CUSTOMER', message: message.message }] });
    await post(messagesPath(id), customer.token, { ...message, message: 'SYNTHETIC altered' }, keyMessage).expect(409);
    const adminReply = { message: 'SYNTHETIC administrator acknowledgement only', expectedVersion: 3 };
    const competing = await Promise.all([
      post(messagesPath(id, true), admin.token, adminReply),
      post(messagesPath(id), customer.token, { message: 'SYNTHETIC parallel customer message', expectedVersion: 3 }),
    ]);
    expect(sortedStatuses(competing)).toEqual([201,409]);
    const current = (await get(detailPath(id), customer.token).expect(200)).body.data;
    expect(current.version).toBe(4);
    expect(current.messages).toHaveLength(2);
    const explicitAdminReply = (await post(messagesPath(id, true), admin.token, { ...adminReply, expectedVersion: 4 }).expect(201)).body.data;
    expect(explicitAdminReply.version).toBe(5);
    expect(explicitAdminReply.messages.at(-1)).toMatchObject({ authorRole: 'ADMIN', message: adminReply.message });
    for (const entry of explicitAdminReply.messages) {
      expect(entry).not.toHaveProperty('authorId');
      expect(entry).not.toHaveProperty('customerId');
    }
    const resolve = { status: 'RESOLVED', expectedVersion: 5 };
    const keyResolve = randomUUID();
    const resolved = (await post(statusPath(id), admin.token, resolve, keyResolve).expect(201)).body.data;
    expect(resolved).toMatchObject({ status: 'RESOLVED', version: 6 });
    await post(statusPath(id), admin.token, { status: 'IN_REVIEW', expectedVersion: 6 }).expect(409);
    await post(messagesPath(id), customer.token, { message: 'SYNTHETIC late customer', expectedVersion: 6 }).expect(409);
    await post(messagesPath(id, true), admin.token, { message: 'SYNTHETIC late admin', expectedVersion: 6 }).expect(409);
    // Exact retries, even after ticket resolution, return current state without another append.
    expect((await post(messagesPath(id), customer.token, message, keyMessage).expect(201)).body.data).toMatchObject({ status: 'RESOLVED', version: 6 });
    expect((await post(statusPath(id), admin.token, start, keyStart).expect(201)).body.data).toMatchObject({ status: 'RESOLVED', version: 6 });
    expect((await post(statusPath(id), admin.token, resolve, keyResolve).expect(201)).body.data).toMatchObject({ status: 'RESOLVED', version: 6 });
    expect(await prisma.supportMessage.count({ where: { ticketId: id } })).toBe(3);
    expect(await prisma.supportMutation.count({ where: { ticketId: id } })).toBe(5);
    const audit = await prisma.auditLog.findMany({ where: { entityId: id } });
    expect(audit.filter(a => a.action === 'SUPPORT_TICKET_CREATED')).toHaveLength(1);
    expect(audit.filter(a => a.action === 'SUPPORT_MESSAGE_ADDED')).toHaveLength(3);
    expect(audit.filter(a => a.action === 'SUPPORT_STATUS_CHANGED')).toHaveLength(2);
    expect(audit.filter(a => a.action === 'SUPPORT_TICKET_VIEWED')).toHaveLength(0);
    expect(JSON.stringify(audit)).not.toContain(message.message);
    expect(JSON.stringify(audit)).not.toContain(adminReply.message);
    expect(JSON.stringify(audit)).not.toContain(initial.description);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toEqual(order);
    expect(await prisma.orderStateHistory.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: customer.id } })).toBe(0);
    expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(0);
  });
});
