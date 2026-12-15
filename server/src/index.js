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
const errorHandler = require('./middleware/errorHandler');
const { requestTracker } = require('./utils/logger');
const openApiSpec = require('./docs/openapi.json');

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();

if (!process.env.JWT_SECRET) {
  throw new Error('FATAL: JWT_SECRET environment variable must be configured.');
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
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Dynamic Manufacturing Cost & Pricing Manager API',
    timestamp: new Date().toISOString()
  });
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

// Global Error Handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Dynamic Costing Server running on port ${PORT} in ${process.env.NODE_ENV} mode`);
  });
}

module.exports = app;
