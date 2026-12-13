const path = require('path');
const dotenv = require('dotenv');

// Load .env.test if present, else .env
dotenv.config({ path: path.resolve(__dirname, '../.env.test') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

if (process.env.NODE_ENV === 'production') {
  throw new Error('FATAL: Automated tests cannot run with NODE_ENV=production');
}

process.env.NODE_ENV = 'test';

if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
} else if (process.env.DATABASE_URL) {
  const parsed = new URL(process.env.DATABASE_URL);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    parsed.pathname = `/${dbName}_test`;
    process.env.DATABASE_URL = parsed.toString();
  }
}

if (!process.env.DATABASE_URL) {
  throw new Error('FATAL: DATABASE_URL is not configured for tests');
}

const finalUrl = new URL(process.env.DATABASE_URL);
const finalDbName = finalUrl.pathname.replace(/^\//, '');
if (!finalDbName.endsWith('_test')) {
  throw new Error(
    `FATAL: Refusing to run destructive/integration tests against non-test database '${finalDbName}'. Database name must end with '_test'.`
  );
}
