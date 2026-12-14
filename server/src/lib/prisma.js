const { PrismaClient } = require('@prisma/client');
const prisma = process.env.PRISMA_BENCHMARK_QUERY_EVENTS === 'true'
  ? new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })
  : new PrismaClient();
module.exports = prisma;
