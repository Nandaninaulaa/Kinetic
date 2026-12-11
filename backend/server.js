import './config/loadEnv.js'; // Must remain first: validate before other modules initialize.

import express from 'express';
import cors from 'cors';
import path from 'path';
import mongoose from 'mongoose';
import { fileURLToPath } from 'url';
import passport from 'passport';
import session from 'express-session';
import connectDB from './config/connectdb.js';
import { MongoSessionStore, ensureSessionStoreIndexes } from './config/sessionStore.js';

import './config/passport.js';
import authRoutes from './routes/auth.js';
import contributionRoutes from './routes/contribution.js';
import kineticRoutes from './routes/kinetic.js';
import orgRoutes from './routes/repo.js';
import fundingEpochRoutes from './routes/fundingEpoch.js';
import payoutLifecycleRoutes from './routes/payoutLifecycle.js';
import treasuryAccountingRoutes from './routes/treasuryAccounting.js';
import webhookRoutes from './routes/webhook.js';
import jobRoutes from './routes/jobs.js';

import { stopHelia } from './services/didService.js';
import { ensureAlgorithmVersion } from './services/contributionService.js';
import { startRepositorySyncScheduler } from './services/repositorySyncScheduler.js';
import BackgroundJob from './models/BackgroundJob.js';
import { enqueueJob, startBackgroundWorker } from './services/backgroundJobs.js';
import { backgroundJobHandlers } from './services/backgroundJobHandlers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || 5000);
const sessionMaxAgeMs = Number(process.env.SESSION_MAX_AGE_MS || 86400000);
const shutdownTimeoutMs = Number(process.env.SHUTDOWN_TIMEOUT_MS || 10000);

const app = express();
if (isProduction) app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));

const configuredOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
const corsOrigins = configuredOrigins.length
    ? configuredOrigins
    : [process.env.FRONTEND_URL || 'http://localhost:3000'];

// CORS runs first so rejected HTTPS requests still receive the correct browser
// headers. Health probes are the only HTTP exceptions in production.
app.use(cors({ origin: corsOrigins, credentials: true }));
if (isProduction) {
    const healthPaths = new Set(['/health', '/health/ready']);
    app.use((req, res, next) => {
        if (req.secure || healthPaths.has(req.path)) return next();
        return res.status(403).json({ error: 'HTTPS is required in production.' });
    });
}

const persistentSessions = isProduction || process.env.SESSION_STORE === 'mongo';
const sessionOptions = {
    name: 'kinetic.sid',
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    proxy: isProduction,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProduction,
        maxAge: sessionMaxAgeMs,
    },
};
if (persistentSessions) {
    sessionOptions.store = new MongoSessionStore({ ttlMs: sessionMaxAgeMs });
} else {
    console.warn('Sessions use in-memory storage. Configure SESSION_STORE=mongo outside local development.');
}
app.use(session(sessionOptions));

app.use(express.json({
    verify: (req, res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true }));
app.use(passport.initialize());
app.use(passport.session());

// Liveness: the process can answer requests. Readiness: MongoDB is connected.
app.get('/health', (_req, res) => {
    res.status(200).json({
        status: 'ok',
        uptimeSeconds: Math.round(process.uptime()),
        environment: process.env.NODE_ENV || 'development',
    });
});
app.get('/health/ready', (_req, res) => {
    const mongoConnected = mongoose.connection.readyState === 1;
    res.status(mongoConnected ? 200 : 503).json({
        status: mongoConnected ? 'ready' : 'not-ready',
        checks: {
            mongo: mongoConnected ? 'up' : 'down',
            sessionStore: persistentSessions ? 'mongo' : 'memory',
        },
    });
});

app.use('/api/org/funding-epochs', fundingEpochRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/contribution', contributionRoutes);
app.use('/api/kinetic', kineticRoutes);
app.use('/api/org', orgRoutes);
app.use('/api/org/payouts', payoutLifecycleRoutes);
app.use('/api/org/treasury', treasuryAccountingRoutes);
app.use('/api/webhook', webhookRoutes);
app.use('/api/jobs', jobRoutes);

// Static frontend
app.use(express.static(path.join(__dirname, '..', 'frontend')));
app.get('/api', (_req, res) => {
    res.json({
        message: 'Kinetic DID Identity API',
        stack: {
            didGeneration: 'key-did-provider-ed25519 (Ceramic / Protocol Labs)',
            didResolution: 'key-did-resolver (Ceramic / Protocol Labs)',
            ipfsStorage: 'Helia in-process node (Protocol Labs) — no account needed',
        },
        endpoints: {
            'GET /api/auth/github': 'Begin GitHub OAuth flow',
            'GET /api/auth/github/callback': 'OAuth callback',
            'POST /api/auth/register-did': 'Register contributor-controlled DID with proof of possession',
            'GET /api/auth/me': 'Current user profile (JWT required)',
            'GET /api/auth/did/:username': 'Resolve DID by GitHub username (public)',
            'GET /api/auth/did-resolve/self': 'Re-resolve your DID live (JWT required)',
            'PUT /api/auth/wallet': 'Link Flow wallet address (JWT required)',
            'GET /api/auth/logout': 'Logout',
        },
    });
});

let stopBackgroundWorker = async () => {};
let stopRepositorySync = async () => {};
let server;

connectDB().then(async () => {
    if (persistentSessions) await ensureSessionStoreIndexes();
    if (process.env.NODE_ENV !== 'test') {
        await BackgroundJob.init();
        stopBackgroundWorker = startBackgroundWorker(backgroundJobHandlers);
        stopRepositorySync = startRepositorySyncScheduler({
            sync: () => enqueueJob('repositorySync', null, {}),
        });
    }
}).catch((error) => {
    console.error('Backend startup failed:', error.message);
    process.exit(1);
});

ensureAlgorithmVersion()
    .then((version) => console.log(`Algorithm version active: ${version.version}`))
    .catch((error) => console.error('Algorithm version seed failed:', error.message));

if (process.env.NODE_ENV !== 'test') {
    server = app.listen(port, () => {
        console.log(`Server running in ${process.env.NODE_ENV || 'development'} mode on port ${port}`);
        if (isProduction) console.log(`CORS allow-list configured for ${corsOrigins.length} origin(s).`);
    });
}

let shutdownPromise;
async function shutdown(signal) {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
        console.log(`\\n${signal} received — shutting down gracefully...`);
        const deadline = setTimeout(() => {
            console.error(`Graceful shutdown exceeded ${shutdownTimeoutMs} ms.`);
            server?.closeAllConnections?.();
            process.exit(1);
        }, shutdownTimeoutMs);
        deadline.unref?.();

        try {
            // Stop new scheduled work, then finish requests already accepted.
            await stopRepositorySync();
            if (server) {
                server.closeIdleConnections?.();
                await new Promise((resolve, reject) => {
                    server.close((error) => error ? reject(error) : resolve());
                });
            }
            // The worker drains its current job before MongoDB is closed.
            await stopBackgroundWorker();
            await stopHelia();
            if (mongoose.connection.readyState !== 0) await mongoose.connection.close(false);
            clearTimeout(deadline);
            console.log('Shutdown complete.');
            process.exit(0);
        } catch (error) {
            clearTimeout(deadline);
            console.error('Shutdown failed:', error.message);
            process.exit(1);
        }
    })();
    return shutdownPromise;
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

export default app;
