'use strict';

require('dotenv').config();

const express = require('express');

// Trigger Supabase client initialization early so startup fails fast if
// env vars are missing, rather than failing on the first authenticated request.
require('./config/supabase');

const commissionsRouter = require('./routes/commissions');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(express.json());

// Health check — no auth required. Used by Railway and load balancers.
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api/commissions', commissionsRouter);

// Catch-all for unrecognized routes.
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Centralized error handler. Express identifies error middleware by arity (4 args).
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('[error]', err);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({ error: err.message || 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`[landcare] API server running on port ${PORT}`);
});

module.exports = app;
