const { Decimal } = require('decimal.js');

const MAX_MONETARY_VALUE = new Decimal('999999999999.9999');

class ValidationError extends Error {
  constructor(message, details = undefined) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
    this.errors = details;
  }
}

const parsePositiveInt = (value, fieldName = 'ID') => {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ValidationError(`Invalid ${fieldName}: must be a positive integer`);
  }
  return num;
};

const sanitizeSortBy = (sortBy, allowedFields, defaultField = 'name') => {
  if (!sortBy || typeof sortBy !== 'string') return defaultField;
  return allowedFields.includes(sortBy) ? sortBy : defaultField;
};

const normalizeEmail = (email) => {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
};

const MIN_PASSWORD_LENGTH = 15;
const MAX_BCRYPT_BYTES = 72;

const validatePasswordStrength = (password) => {
  if (typeof password !== 'string' || password.length === 0) {
    throw new ValidationError('Password is required');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }
  const byteLength = Buffer.byteLength(password, 'utf8');
  if (byteLength > MAX_BCRYPT_BYTES) {
    throw new ValidationError(`Password must not exceed ${MAX_BCRYPT_BYTES} UTF-8 bytes`);
  }
  return password;
};

const parseDecimalInput = (
  value,
  fieldName = 'value',
  { required = false, min = 0, max = MAX_MONETARY_VALUE, allowZero = true, defaultValue = undefined } = {}
) => {
  if (value === undefined || value === null || value === '') {
    if (required) {
      throw new ValidationError(`${fieldName} is required`);
    }
    if (defaultValue !== undefined) {
      return new Decimal(defaultValue);
    }
    return null;
  }

  if (typeof value === 'boolean' || (typeof value === 'object' && !(value instanceof Decimal))) {
    throw new ValidationError(`Invalid ${fieldName}: must be a numeric value`);
  }

  let dec;
  try {
    dec = value instanceof Decimal ? value : new Decimal(typeof value === 'string' ? value.trim() : value);
  } catch {
    throw new ValidationError(`Invalid ${fieldName}: must be a valid number`);
  }

  if (!dec.isFinite() || dec.isNaN()) {
    throw new ValidationError(`Invalid ${fieldName}: must be a finite number`);
  }

  if (!allowZero && dec.isZero()) {
    throw new ValidationError(`${fieldName} must be greater than zero`);
  }

  if (min !== null && min !== undefined && dec.lessThan(min)) {
    throw new ValidationError(`${fieldName} must be at least ${min}`);
  }

  if (max !== null && max !== undefined && dec.greaterThan(max)) {
    throw new ValidationError(`${fieldName} exceeds maximum allowed precision/limit`);
  }

  return dec;
};

const parseValidDate = (value, fieldName = 'date', { required = false } = {}) => {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ValidationError(`${fieldName} is required`);
    return null;
  }
  const d = new Date(value);
  if (isNaN(d.getTime())) {
    throw new ValidationError(`Invalid ${fieldName}: must be a valid date`);
  }
  return d;
};

module.exports = {
  ValidationError,
  parsePositiveInt,
  sanitizeSortBy,
  normalizeEmail,
  validatePasswordStrength,
  parseDecimalInput,
  parseValidDate,
  MAX_MONETARY_VALUE,
  MIN_PASSWORD_LENGTH,
  MAX_BCRYPT_BYTES
};
