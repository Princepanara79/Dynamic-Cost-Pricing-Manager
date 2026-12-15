require('dotenv').config();
const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth');
const rawMaterialRoutes = require('./routes/rawMaterials');
const componentRoutes = require('./routes/components');
const productRoutes = require('./routes/products');
const clientRoutes = require('./routes/clients');
const clientPriceRoutes = require('./routes/clientPrices');
const salesRoutes = require('./routes/sales');
const dashboardRoutes = require('./routes/dashboard');
const whatIfRoutes = require('./routes/whatIf');
const reportsRoutes = require('./routes/reports');
const settingsRoutes = require('./routes/settings');
const supplierRoutes = require('./routes/suppliers');
const commercialControlRoutes = require('./routes/commercialControl');
const quotationRoutes = require('./routes/quotations');
const operationsRoutes = require('./routes/operations');
const intelligenceRoutes = require('./routes/intelligence');
const integrationRoutes = require('./routes/integrations');
const prisma = require('./lib/prisma');
const errorHandler = require('./middleware/errorHandler');
const { requestTracker } = require('./utils/logger');
const openApiSpec = require('./docs/openapi.json');

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();

if (!process.env.JWT_SECRET) {
  throw new Error('FATAL: JWT_SECRET environment variable must be configured.');
}
if (!process.env.DATABASE_URL) {
  throw new Error('FATAL: DATABASE_URL environment variable must be configured.');
}

const trustProxyEnv = process.env.TRUST_PROXY;
if (trustProxyEnv === 'true') {
  app.set('trust proxy', 1);
} else if (trustProxyEnv && !Number.isNaN(Number(trustProxyEnv)) && Number(trustProxyEnv) > 0) {
  app.set('trust proxy', Number(trustProxyEnv));
} else {
  app.set('trust proxy', false);
}

app.use(helmet());

const devOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const configuredOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(',').map(o => o.trim()).filter(Boolean)
  : [];
const allowedOrigins = process.env.NODE_ENV === 'production'
  ? configuredOrigins
  : [...new Set([...configuredOrigins, ...devOrigins])];

app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      const err = new Error('Not allowed by CORS');
      err.statusCode = 403;
      callback(err);
    }
  },
  credentials: true
}));
app.use(express.json({ limit: '1mb' }));
app.use(requestTracker);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'test' ? 1000 : 20,
  message: { error: 'Too many requests from this IP, please try again later.' }
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 5000 : 300,
  message: { error: 'Too many API requests, please try again later.' }
});

// Apply rate limiter to auth routes and general API routes
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api', apiLimiter);

// Health Check
let totalHttpRequests = 0;
let totalHttpErrors = 0;
app.use((req, res, next) => {
  totalHttpRequests++;
  res.on('finish', () => {
    if (res.statusCode >= 500) totalHttpErrors++;
  });
  next();
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Dynamic Manufacturing Cost & Pricing Manager API',
    timestamp: new Date().toISOString()
  });
});

app.get('/api/health/live', (req, res) => {
  res.json({ status: 'alive', uptimeSeconds: Math.round(process.uptime()) });
});

app.get('/api/health/ready', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ready', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'not_ready', database: 'disconnected' });
  }
});

app.get('/api/metrics', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    const expected = process.env.METRICS_TOKEN;
    const authHdr = req.headers.authorization || '';
    if (!expected || authHdr !== `Bearer ${expected}`) {
      return res.status(403).json({ error: 'Metrics endpoint restricted in production' });
    }
  }
  const mem = process.memoryUsage();
  res.type('text/plain; version=0.0.4').send([
    '# HELP http_requests_total Total HTTP requests handled',
    '# TYPE http_requests_total counter',
    `http_requests_total ${totalHttpRequests}`,
    '# HELP http_request_errors_total Total HTTP 5xx responses',
    '# TYPE http_request_errors_total counter',
    `http_request_errors_total ${totalHttpErrors}`,
    '# HELP process_resident_memory_bytes Resident set size in bytes',
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${mem.rss}`,
    '# HELP process_uptime_seconds Node.js process uptime in seconds',
    '# TYPE process_uptime_seconds gauge',
    `process_uptime_seconds ${Math.round(process.uptime())}`
  ].join('\n'));
});

if (process.env.NODE_ENV !== 'production') {
  app.get('/api/docs/openapi.json', (req, res) => {
    res.json(openApiSpec);
  });
}

// API Routes
app.use('/api/raw-materials', rawMaterialRoutes);
app.use('/api/components', componentRoutes);
app.use('/api/products', productRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/client-prices', clientPriceRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/what-if', whatIfRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api', commercialControlRoutes);
app.use('/api', quotationRoutes);
app.use('/api', operationsRoutes);
app.use('/api', intelligenceRoutes);
app.use('/api/integrations', integrationRoutes);

// Global Error Handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;
if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`Dynamic Costing Server running on port ${PORT} in ${process.env.NODE_ENV} mode`);
  });

  const gracefulShutdown = async (signal) => {
    console.log(`Received ${signal}; shutting down gracefully...`);
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

module.exports = app;
