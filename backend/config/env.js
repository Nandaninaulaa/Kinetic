/**
 * Startup configuration rules. validateEnv() is pure so each rule can be
 * tested without loading dotenv, opening sockets, or exiting the process.
 * Error messages must never echo values: URLs may contain credentials.
 */
const MIN_SECRET_BYTES = 32;
const MIN_DISTINCT_CHARACTERS = 8;
const PLACEHOLDER_PATTERN = /change.?me|replace.?me|placeholder|example|^your|<[^>]*>|dev.?session.?secret|did.?seed.?secret/i;
const COMMON_WORDS = new Set(['secret', 'password', 'test', 'dev', 'default', 'dummy', 'none', 'null', 'undefined']);
const isPlaceholder = (value) => PLACEHOLDER_PATTERN.test(value) || COMMON_WORDS.has(value.toLowerCase());

function generatedSecret(value) {
    if (isPlaceholder(value)) return 'is a placeholder or a known default, not a real secret';
    if (Buffer.byteLength(value, 'utf8') < MIN_SECRET_BYTES) return `must be at least ${MIN_SECRET_BYTES} bytes long`;
    if (new Set(value).size < MIN_DISTINCT_CHARACTERS) return 'is too repetitive to be a random secret';
    return null;
}
function issuedCredential(value) {
    if (isPlaceholder(value)) return 'is a placeholder, not a real credential';
    if (/\\s/.test(value)) return 'must not contain whitespace';
    return null;
}
function mongodbUri(value) {
    if (/<[^>]+>/.test(value)) return 'still contains a <placeholder>';
    if (!/^mongodb(\\+srv)?:\\/\\/[^\\s/]/.test(value)) return 'must be a mongodb:// or mongodb+srv:// connection string';
    return null;
}
function httpUrl(value) {
    try {
        const parsed = new URL(value);
        if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) return null;
    } catch { /* Do not include parser errors; they can contain the input. */ }
    return 'must be an absolute http:// or https:// URL';
}
function originList(value) {
    const parts = value.split(',').map((part) => part.trim());
    if (!parts.length || parts.some((part) => !part)) return 'must be a comma-separated list of origins';
    for (const part of parts) {
        try {
            const url = new URL(part);
            if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.origin !== part || url.username || url.password) {
                return 'must contain only absolute origins (scheme and host, without paths, credentials, query, or fragment)';
            }
        } catch { return 'must contain only absolute http:// or https:// origins'; }
    }
    return null;
}
function port(value) {
    return /^\\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535 ? null : 'must be a whole number from 1 to 65535';
}
function flowAddress(value) {
    return /^0x[0-9a-fA-F]{16}$/.test(value) ? null : 'must be 0x followed by 16 hexadecimal characters';
}
function flowPrivateKey(value) {
    return /^(0x)?[0-9a-fA-F]{64}$/.test(value) ? null : 'must be 64 hexadecimal characters';
}
function wholeNumberInRange(min, max) {
    return (value) => /^\\d+$/.test(value) && Number(value) >= min && Number(value) <= max
        ? null : `must be a whole number from ${min} to ${max}`;
}
const ONE_DAY_MS = 86400000;
const RULES = {
    MONGODB_URI: { required: true, check: mongodbUri },
    GITHUB_CLIENT_ID: { required: true, check: issuedCredential },
    GITHUB_CLIENT_SECRET: { required: true, check: issuedCredential },
    SESSION_SECRET: { required: true, check: generatedSecret },
    JWT_SECRET: { required: true, check: generatedSecret },
    DID_SEED_SECRET: { required: true, check: generatedSecret },
    GITHUB_WEBHOOK_SECRET: { required: true, check: generatedSecret },
    GITHUB_PAT: { check: issuedCredential },
    GITHUB_CALLBACK_URL: { check: httpUrl },
    FRONTEND_URL: { check: httpUrl },
    PORT: { check: port },
    FLOW_ADDRESS: { check: flowAddress },
    FLOW_CONTRACT_ADDRESS: { check: flowAddress },
    FLOW_PRIVATE_KEY: { check: flowPrivateKey },
    CORS_ORIGINS: { check: originList },
    SESSION_STORE: { check: (value) => value === 'mongo' ? null : "must be 'mongo' when set" },
    SESSION_MAX_AGE_MS: { check: wholeNumberInRange(60000, ONE_DAY_MS * 30) },
    TRUST_PROXY_HOPS: { check: wholeNumberInRange(0, 16) },
    SHUTDOWN_TIMEOUT_MS: { check: wholeNumberInRange(1000, 120000) },
};
function checkValue(value, { required, check }) {
    if (value === undefined || value === '') return required ? 'is required but not set' : null;
    if (value !== value.trim()) return 'must not be blank or have spaces around it';
    return check(value);
}
function findReusedSecrets(env) {
    const firstUse = new Map();
    const errors = [];
    for (const [name, rule] of Object.entries(RULES)) {
        const value = env[name];
        if (rule.check !== generatedSecret || checkValue(value, rule)) continue;
        if (firstUse.has(value)) errors.push({ name, reason: `must be different from ${firstUse.get(value)}` });
        else firstUse.set(value, name);
    }
    return errors;
}

export function validateEnv(env) {
    const errors = [];
    for (const [name, rule] of Object.entries(RULES)) {
        const reason = checkValue(env[name], rule);
        if (reason) errors.push({ name, reason });
    }
    errors.push(...findReusedSecrets(env));
    if (!env.FLOW_ADDRESS && (env.FLOW_PRIVATE_KEY || env.FLOW_CONTRACT_ADDRESS)) {
        errors.push({ name: 'FLOW_ADDRESS', reason: 'is required when FLOW_PRIVATE_KEY or FLOW_CONTRACT_ADDRESS is set' });
    }
    if (env.NODE_ENV === 'production') {
        if (!env.CORS_ORIGINS) errors.push({ name: 'CORS_ORIGINS', reason: 'is required when NODE_ENV is production' });
        if (env.SESSION_STORE !== 'mongo') errors.push({ name: 'SESSION_STORE', reason: "must be set to 'mongo' when NODE_ENV is production" });
        if (env.CORS_ORIGINS) {
            const origins = env.CORS_ORIGINS.split(',').map((origin) => origin.trim());
            if (origins.some((origin) => origin && !origin.startsWith('https://'))) {
                errors.push({ name: 'CORS_ORIGINS', reason: 'production browser origins must use HTTPS' });
            }
        }
    }
    const warnings = [];
    if (!env.FLOW_PRIVATE_KEY) warnings.push('FLOW_PRIVATE_KEY is not set, so on-chain payout transactions will fail until it is configured.');
    if (!env.GITHUB_PAT) warnings.push('GITHUB_PAT is not set, so Proof-of-Build cannot be verified and new contributions will not be scored.');
    if (env.NODE_ENV !== 'production') warnings.push('NODE_ENV is not production; development CORS and cookie settings are active. Do not deploy this configuration.');
    if (env.NODE_ENV === 'production' && env.TRUST_PROXY_HOPS === undefined) warnings.push('TRUST_PROXY_HOPS is not set; the app assumes one reverse proxy. Set 0 when TLS terminates in the app.');
    if (env.SESSION_MAX_AGE_MS && Number(env.SESSION_MAX_AGE_MS) > ONE_DAY_MS * 7) warnings.push('SESSION_MAX_AGE_MS is longer than seven days.');
    return { errors, warnings };
}

export function formatConfigErrors(errors) {
    return [
        'Server configuration is invalid, so the server will not start.', '',
        ...errors.map(({ name, reason }) => `  - ${name} ${reason}`), '',
        'Set these in the environment or in backend/.env (see backend/.env.example).',
        'Generate each secret separately with:',
        `  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    ].join('\\n');
}
