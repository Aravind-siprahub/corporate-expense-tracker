import { assertCorporateEnvironment } from './guard';
// Must run before anything else touches the database or secrets.
assertCorporateEnvironment();

import express from 'express';
import type { ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { HttpError } from './lib';
import { auth } from './routes/auth';
import { organization } from './routes/corp/organization';
import { employees } from './routes/corp/employees';
import { expenses } from './routes/corp/expenses';
import { accounts } from './routes/corp/accounts';
import { policies } from './routes/corp/policies';
import { approvals } from './routes/corp/approvals';
import { aiStats } from './routes/corp/aiStats';
import { channels } from './routes/corp/channels';
import { slackWebhook } from './routes/slackWebhook';
import { whatsappWebhook } from './routes/whatsappWebhook';
import { dev } from './routes/dev';
import { simulator } from './routes/corp/simulator';
import { simulatorEnabled } from './channels/types';
import { startWorker } from './pipeline/worker';
import { ingestMessage } from './channels/ingest';
import { startEmailPoller } from './channels/email';
import { startRetentionJob } from './retention';
import { receipts } from './routes/corp/receipts';
import { reimbursements } from './routes/corp/reimbursements';
import { reports } from './routes/corp/reports';
import { auditRoutes } from './routes/corp/auditRoutes';
import { notifications } from './routes/corp/notifications';
import { departments } from './routes/corp/departments';
import { violations } from './routes/corp/violations';
import { startApprovalReminders } from './notifications';

// Exported so the automated tests can start the app on a random port.
export const app = express();
const PORT = process.env.PORT || 3001;

// Remove technology disclosure header
app.disable('x-powered-by');

// Security headers middleware
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
  }),
);

// Behind a tunnel or reverse proxy, the real client IP is in X-Forwarded-For. Set TRUST_PROXY=1
// (number of proxies) there so rate limits count each person, not the whole proxy as one user.
// Leave it unset when the API is reached directly, otherwise the header could be forged.
if (process.env.TRUST_PROXY) {
  const n = Number(process.env.TRUST_PROXY);
  app.set('trust proxy', Number.isNaN(n) ? process.env.TRUST_PROXY : n);
}

// Only the listed web origins may call the API from a browser. Mobile apps send no Origin.
const defaultOrigins = ['http://localhost:3000', 'http://127.0.0.1:3000'];
const configuredOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const origins = [...defaultOrigins, ...configuredOrigins];

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (origins.includes(origin)) return cb(null, true);
      try {
        const url = new URL(origin);
        // Allow local network IPs (e.g. 192.168.x.x, 10.x.x.x) and devtunnels
        if (/^(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|localhost|127\.0\.0\.1)$/.test(url.hostname)) {
          return cb(null, true);
        }
        if (url.hostname.endsWith('.devtunnels.ms')) {
          return cb(null, true);
        }
      } catch {
        /* invalid url */
      }
      cb(null, false);
    },
    credentials: true,
    // Lets the web app read the refreshed session token.
    exposedHeaders: ['x-refresh-token'],
  }),
);
app.use(slackWebhook); // reads its own raw body, so it comes before the JSON parser
app.use(whatsappWebhook); // same: Meta signs the raw bytes
// The test chat sends a receipt photo or PDF as base64, which needs a bigger body than anything else. Only while the
// development simulator is on (never in production), and only for that one route.
const bigJson = express.json({ limit: '15mb' });
app.use('/corp/simulator/send', (req, res, next) => (simulatorEnabled() ? bigJson(req, res, next) : next()));
app.use(express.json({ limit: '100kb' }));

app.get('/', (_req, res) => {
  // RENDER_GIT_COMMIT is set by Render to the commit this deploy was built from. It lets anyone check which version is live.
  res.json({ ok: true, service: 'corporate-expense-tracker-api', commit: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null });
});

app.use(auth, organization, employees, departments, expenses, accounts, policies, violations, approvals, receipts, reimbursements, reports, auditRoutes, notifications, aiStats, channels, dev, simulator);

app.use((_req, _res, next) => next(new HttpError(404, 'Not found')));

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      message: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  if ((err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ message: 'That request is too large' });
    return;
  }
  console.error(err);
  res.status(500).json({ message: 'Something went wrong' });
};
app.use(onError);

// Only start listening when run directly (not when the tests import the app).
if (require.main === module) {
  app.listen(PORT, () => console.log(`API listening on port ${PORT}`));
  // One process works through the queue of chat messages. (A single worker keeps each person's messages in order.)
  startWorker();
  startRetentionJob();
  startApprovalReminders();
  startEmailPoller(ingestMessage); // only runs when EMAIL_INBOX and the Entra settings are set
}
