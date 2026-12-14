const prisma = require('../lib/prisma');
const bcrypt = require('bcryptjs');
const { getTenantContext } = require('../middleware/auth');
const { normalizeEmail, validatePasswordStrength } = require('../utils/validation');
const { parsePagination, buildPaginatedResponse } = require('../utils/pagination');

const ALLOWED_TENANT_ROLES = ['manufacturer', 'manufacturer_admin'];
const ALLOWED_SETTING_KEYS = ['company_name', 'currency_symbol', 'currency_code', 'decimal_precision'];

// GET /api/settings
const getSettings = async (req, res, next) => {
  try {
    const { manufacturerId } = getTenantContext(req);
    const tenantPrefix = `tenant:${manufacturerId}:`;

    const settings = await prisma.systemSetting.findMany({
      where: {
        OR: [
          { key: { in: ALLOWED_SETTING_KEYS } },
          { key: { startsWith: tenantPrefix } }
        ]
      }
    });

    const settingsMap = {};
    // Apply global defaults first
    settings
      .filter(s => !s.key.startsWith('tenant:'))
      .forEach(s => {
        settingsMap[s.key] = s.value;
      });
    // Overlay tenant-specific settings
    settings
      .filter(s => s.key.startsWith(tenantPrefix))
      .forEach(s => {
        const cleanKey = s.key.slice(tenantPrefix.length);
        settingsMap[cleanKey] = s.value;
      });

    res.json(settingsMap);
  } catch (error) {
    next(error);
  }
};

// PUT /api/settings
const updateSettings = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const settings = req.body;

    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return res.status(400).json({ error: 'Invalid settings payload' });
    }

    const tenantPrefix = `tenant:${manufacturerId}:`;
    const entries = Object.entries(settings).filter(([key]) => ALLOWED_SETTING_KEYS.includes(key));

    await prisma.$transaction(async (tx) => {
      for (const [key, value] of entries) {
        const scopedKey = `${tenantPrefix}${key}`;
        await tx.systemSetting.upsert({
          where: { key: scopedKey },
          update: { value: String(value) },
          create: { key: scopedKey, value: String(value), description: `Tenant ${manufacturerId} setting for ${key}` }
        });
      }

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'UPDATE_SETTINGS',
          entity: 'SystemSetting',
          entityId: manufacturerId,
          details: `Updated tenant settings: ${entries.map(([k]) => k).join(', ')}`
        }
      });
    });

    res.json({ message: 'Settings updated successfully' });
  } catch (error) {
    next(error);
  }
};

// GET /api/settings/users
const getUsers = async (req, res, next) => {
  try {
    const { manufacturerId, role } = getTenantContext(req);
    const where = role === 'super_admin' ? {} : { manufacturerId };
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query);

    const [users, totalRecords] = await Promise.all([
      prisma.user.findMany({
        where,
        ...(isPaginated ? { skip, take } : {}),
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          manufacturerId: true,
          isActive: true,
          createdAt: true
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
      }),
      isPaginated ? prisma.user.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(users, totalRecords, page, limit));
    }
    res.json(users);
  } catch (error) {
    next(error);
  }
};

// POST /api/settings/users
const createUser = async (req, res, next) => {
  try {
    const { manufacturerId, userId } = getTenantContext(req);
    const { password, name, role = 'manufacturer' } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!email || !password || !name || !name.trim()) {
      return res.status(400).json({ error: 'Email, password, and name are required' });
    }

    validatePasswordStrength(password);

    if (!ALLOWED_TENANT_ROLES.includes(role)) {
      return res.status(400).json({ error: 'Invalid role. Allowed roles: manufacturer, manufacturer_admin' });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: 'User with this email already exists' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          password: hashedPassword,
          name: name.trim(),
          role,
          manufacturerId
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          manufacturerId: true,
          isActive: true,
          createdAt: true
        }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId,
          userId,
          action: 'CREATE_USER',
          entity: 'User',
          entityId: created.id,
          details: `Created user ${created.email} with role ${created.role}`
        }
      });

      return created;
    });

    res.status(201).json(user);
  } catch (error) {
    next(error);
  }
};

// GET /api/settings/audit-logs
const getAuditLogs = async (req, res, next) => {
  try {
    const { manufacturerId, role } = getTenantContext(req);
    const { entity } = req.query;
    const { isPaginated, page, limit, skip, take } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });

    const where = role === 'super_admin' ? {} : { manufacturerId };
    if (entity) where.entity = entity;

    const [logs, totalRecords] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip: isPaginated ? skip : 0,
        take: isPaginated ? take : limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          user: { select: { id: true, name: true, email: true } }
        }
      }),
      isPaginated ? prisma.auditLog.count({ where }) : Promise.resolve(0)
    ]);

    if (isPaginated) {
      return res.json(buildPaginatedResponse(logs, totalRecords, page, limit));
    }
    res.json(logs);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getSettings,
  updateSettings,
  getUsers,
  createUser,
  getAuditLogs
};
