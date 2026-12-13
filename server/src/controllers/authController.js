const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { validationResult } = require('express-validator');
const prisma = require('../lib/prisma');
const { normalizeEmail, validatePasswordStrength } = require('../utils/validation');
const { parseCookies, getRefreshCookieOptions, getCsrfCookieOptions } = require('../utils/cookies');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const hashRefreshToken = (rawToken) =>
  crypto.createHash('sha256').update(rawToken).digest('hex');

const signAccessToken = (user, sessionId) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
  return jwt.sign(
    { id: user.id, manufacturerId: user.manufacturerId, role: user.role, sid: sessionId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m', algorithm: 'HS256' }
  );
};

const issueSessionAndCookies = async (txOrPrisma, res, user) => {
  const rawRefreshToken = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const session = await txOrPrisma.userSession.create({
    data: {
      userId: user.id,
      manufacturerId: user.manufacturerId,
      tokenHash: hashRefreshToken(rawRefreshToken),
      roleAtIssue: user.role,
      expiresAt
    }
  });

  res.cookie('refreshToken', rawRefreshToken, getRefreshCookieOptions());
  res.cookie('csrfToken', csrfToken, getCsrfCookieOptions());

  const accessToken = signAccessToken(user, session.id);
  return { accessToken, csrfToken, session };
};

const register = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { password, name, companyName } = req.body;
    const email = normalizeEmail(req.body.email);
    validatePasswordStrength(password);

    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(409).json({ error: 'User already exists' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const { user, accessToken } = await prisma.$transaction(async (tx) => {
      const manufacturer = await tx.manufacturer.create({
        data: {
          name: companyName || `${name}'s Manufacturing`
        }
      });

      const createdUser = await tx.user.create({
        data: {
          email,
          password: hashedPassword,
          name,
          role: 'manufacturer_admin',
          manufacturerId: manufacturer.id
        }
      });

      const { accessToken: token } = await issueSessionAndCookies(tx, res, createdUser);
      return { user: createdUser, accessToken: token };
    });

    res.status(201).json({
      token: accessToken,
      accessToken,
      user: { id: user.id, email: user.email, name: user.name, role: user.role, manufacturerId: user.manufacturerId }
    });
  } catch (error) {
    next(error);
  }
};

const login = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { password } = req.body;
    const email = normalizeEmail(req.body.email);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'Invalid credentials or inactive account' });
    }

    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const { accessToken } = await issueSessionAndCookies(prisma, res, user);

    res.json({
      token: accessToken,
      accessToken,
      user: { id: user.id, email: user.email, name: user.name, role: user.role, manufacturerId: user.manufacturerId }
    });
  } catch (error) {
    next(error);
  }
};

const refresh = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawRefreshToken = cookies.refreshToken;
    const csrfCookie = cookies.csrfToken;
    const csrfHeader = req.headers['x-csrf-token'];

    if (!rawRefreshToken) {
      return res.status(401).json({ error: 'Unauthorized: No refresh session' });
    }

    if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
      return res.status(403).json({ error: 'Forbidden: Invalid CSRF token' });
    }

    const tokenHash = hashRefreshToken(rawRefreshToken);
    const existingSession = await prisma.userSession.findUnique({
      where: { tokenHash },
      include: { user: true }
    });

    if (!existingSession) {
      return res.status(401).json({ error: 'Unauthorized: Invalid refresh session' });
    }

    // Refresh-token reuse detection: revoke all sessions for this user
    if (existingSession.isRevoked) {
      await prisma.userSession.updateMany({
        where: { userId: existingSession.userId },
        data: { isRevoked: true }
      });
      res.clearCookie('refreshToken', { path: '/api/auth' });
      res.clearCookie('csrfToken', { path: '/' });
      return res.status(401).json({ error: 'Unauthorized: Session reuse detected' });
    }

    const user = existingSession.user;
    if (
      existingSession.expiresAt <= new Date() ||
      !user ||
      !user.isActive ||
      existingSession.roleAtIssue !== user.role ||
      existingSession.manufacturerId !== user.manufacturerId
    ) {
      await prisma.userSession.update({
        where: { id: existingSession.id },
        data: { isRevoked: true }
      });
      res.clearCookie('refreshToken', { path: '/api/auth' });
      res.clearCookie('csrfToken', { path: '/' });
      return res.status(401).json({ error: 'Unauthorized: Session expired or invalidated' });
    }

    // Rotate refresh token atomically
    const newRawRefresh = crypto.randomBytes(32).toString('hex');
    const newCsrf = crypto.randomBytes(24).toString('hex');
    const newExpiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await prisma.userSession.update({
      where: { id: existingSession.id },
      data: {
        tokenHash: hashRefreshToken(newRawRefresh),
        expiresAt: newExpiresAt,
        lastUsedAt: new Date()
      }
    });

    res.cookie('refreshToken', newRawRefresh, getRefreshCookieOptions());
    res.cookie('csrfToken', newCsrf, getCsrfCookieOptions());

    const accessToken = signAccessToken(user, existingSession.id);
    res.json({
      token: accessToken,
      accessToken,
      user: { id: user.id, email: user.email, name: user.name, role: user.role, manufacturerId: user.manufacturerId }
    });
  } catch (error) {
    next(error);
  }
};

const logout = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawRefreshToken = cookies.refreshToken;
    const csrfCookie = cookies.csrfToken;
    const csrfHeader = req.headers['x-csrf-token'];

    // If cookie-authenticated logout is used without bearer token, enforce CSRF check
    if (rawRefreshToken && !req.headers.authorization) {
      if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
        return res.status(403).json({ error: 'Forbidden: Invalid CSRF token' });
      }
    }

    if (rawRefreshToken) {
      await prisma.userSession.updateMany({
        where: { tokenHash: hashRefreshToken(rawRefreshToken) },
        data: { isRevoked: true }
      });
    }

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      try {
        const decoded = jwt.verify(req.headers.authorization.split(' ')[1], process.env.JWT_SECRET, {
          algorithms: ['HS256']
        });
        if (decoded.sid) {
          await prisma.userSession.updateMany({
            where: { id: decoded.sid, userId: decoded.id },
            data: { isRevoked: true }
          });
        }
      } catch {
        // Ignore expired/invalid bearer during logout
      }
    }

    res.clearCookie('refreshToken', { path: '/api/auth' });
    res.clearCookie('csrfToken', { path: '/' });
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    next(error);
  }
};

const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required' });
    }
    validatePasswordStrength(newPassword);

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const valid = await bcrypt.compare(currentPassword, user.password);
    if (!valid) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { password: hashedPassword }
      });

      // Revoke all other active sessions
      await tx.userSession.updateMany({
        where: {
          userId: user.id,
          id: { not: req.sessionId }
        },
        data: { isRevoked: true }
      });

      await tx.auditLog.create({
        data: {
          manufacturerId: user.manufacturerId,
          userId: user.id,
          action: 'CHANGE_PASSWORD',
          entity: 'User',
          entityId: user.id,
          details: 'Password changed and other sessions revoked'
        }
      });
    });

    res.json({ message: 'Password updated successfully' });
  } catch (error) {
    next(error);
  }
};

const getMe = async (req, res, next) => {
  try {
    res.json({ user: req.user });
  } catch (error) {
    next(error);
  }
};

module.exports = { register, login, refresh, logout, changePassword, getMe };
