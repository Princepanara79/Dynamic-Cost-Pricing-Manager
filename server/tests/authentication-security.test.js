const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/index');
const prisma = require('../src/lib/prisma');

const extractCookies = (setCookieHeaders = []) => {
  const map = {};
  setCookieHeaders.forEach((header) => {
    const [pair] = header.split(';');
    const idx = pair.indexOf('=');
    if (idx !== -1) {
      map[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  });
  return map;
};

describe('Authentication, Password Policy & Session Security', () => {
  const runId = Date.now();
  const createdManufacturerIds = [];

  afterAll(async () => {
    if (createdManufacturerIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { manufacturerId: { in: createdManufacturerIds } } });
      await prisma.userSession.deleteMany({ where: { manufacturerId: { in: createdManufacturerIds } } });
      await prisma.user.deleteMany({ where: { manufacturerId: { in: createdManufacturerIds } } });
      await prisma.manufacturer.deleteMany({ where: { id: { in: createdManufacturerIds } } });
    }
    await prisma.$disconnect();
  });

  test('Rejects passwords shorter than 15 characters on registration', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Short Pass Mfg ${runId}`,
        name: 'Short User',
        email: `short_${runId}@test.com`,
        password: 'ShortPass123!' // 13 chars
      });
    expect(res.status).toBe(400);
  });

  test('Rejects passwords exceeding 72 UTF-8 bytes without silent truncation', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Long Pass Mfg ${runId}`,
        name: 'Long User',
        email: `long_${runId}@test.com`,
        password: 'A'.repeat(73)
      });
    expect(res.status).toBe(400);
  });

  test('Allows existing users with legacy short passwords to log in', async () => {
    const mfg = await prisma.manufacturer.create({ data: { name: `Legacy Mfg ${runId}` } });
    createdManufacturerIds.push(mfg.id);
    const hash = await bcrypt.hash('legacy123', 10);
    await prisma.user.create({
      data: {
        email: `legacy_${runId}@test.com`,
        password: hash,
        name: 'Legacy User',
        role: 'manufacturer_admin',
        manufacturerId: mfg.id
      }
    });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: `legacy_${runId}@test.com`, password: 'legacy123' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.accessToken).toBeTruthy();
    expect(loginRes.body.user.password).toBeUndefined();
  });

  test('Issues HttpOnly refresh cookie, enforces CSRF, rotates tokens, and detects reuse', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Session Mfg ${runId}`,
        name: 'Session Admin',
        email: `sess_${runId}@test.com`,
        password: 'ValidPassphrase15Plus!'
      });
    expect(reg.status).toBe(201);
    createdManufacturerIds.push(reg.body.user.manufacturerId);

    const cookies1 = extractCookies(reg.headers['set-cookie']);
    expect(cookies1.refreshToken).toBeTruthy();
    expect(cookies1.csrfToken).toBeTruthy();

    // Missing CSRF header -> 403
    const badCsrf = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [`refreshToken=${cookies1.refreshToken}`, `csrfToken=${cookies1.csrfToken}`]);
    expect(badCsrf.status).toBe(403);

    // Valid refresh -> rotates token
    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [`refreshToken=${cookies1.refreshToken}`, `csrfToken=${cookies1.csrfToken}`])
      .set('X-CSRF-Token', cookies1.csrfToken);
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTruthy();

    const cookies2 = extractCookies(refreshRes.headers['set-cookie']);
    expect(cookies2.refreshToken).not.toBe(cookies1.refreshToken);

    // Logout revokes session
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${refreshRes.body.accessToken}`)
      .set('Cookie', [`refreshToken=${cookies2.refreshToken}`, `csrfToken=${cookies2.csrfToken}`])
      .set('X-CSRF-Token', cookies2.csrfToken);
    expect(logoutRes.status).toBe(200);

    // Revoked bearer token rejected
    const meAfterLogout = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${refreshRes.body.accessToken}`);
    expect(meAfterLogout.status).toBe(401);

    // Reusing revoked refresh token rejected
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [`refreshToken=${cookies2.refreshToken}`, `csrfToken=${cookies2.csrfToken}`])
      .set('X-CSRF-Token', cookies2.csrfToken);
    expect(reuseRes.status).toBe(401);
  });

  test('Disabled account and role-changed account cannot use existing access tokens', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        companyName: `Revoke Mfg ${runId}`,
        name: 'Revoke Admin',
        email: `revoke_${runId}@test.com`,
        password: 'AnotherStrongPassword15!'
      });
    expect(reg.status).toBe(201);
    createdManufacturerIds.push(reg.body.user.manufacturerId);
    const { accessToken, user } = reg.body;

    // Role change invalidates existing session
    await prisma.user.update({ where: { id: user.id }, data: { role: 'manufacturer' } });
    const afterRoleChange = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(afterRoleChange.status).toBe(401);

    // Re-login and then disable account
    const login2 = await request(app)
      .post('/api/auth/login')
      .send({ email: `revoke_${runId}@test.com`, password: 'AnotherStrongPassword15!' });
    expect(login2.status).toBe(200);

    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    const afterDisable = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login2.body.accessToken}`);
    expect(afterDisable.status).toBe(401);
  });

  test('Rejects unauthorized CORS origin', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');
    expect(res.status).toBe(403);
  });
});
