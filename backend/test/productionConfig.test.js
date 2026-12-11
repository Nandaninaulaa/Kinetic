import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEnv } from '../config/env.js';

const base = {
    MONGODB_URI: 'mongodb://127.0.0.1:27017/kinetic',
    GITHUB_CLIENT_ID: 'Iv1.abc123',
    GITHUB_CLIENT_SECRET: 'abc123def456',
    SESSION_SECRET: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
    JWT_SECRET: 'b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7',
    DID_SEED_SECRET: 'c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
    GITHUB_WEBHOOK_SECRET: 'd4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9',
};
const production = {
    ...base,
    NODE_ENV: 'production',
    SESSION_STORE: 'mongo',
    CORS_ORIGINS: 'https://app.kinetic.example',
};
const errorsFor = (env) => validateEnv(env).errors;

test('production refuses to boot without explicit CORS origins', () => {
    const env = { ...production };
    delete env.CORS_ORIGINS;
    assert.ok(errorsFor(env).some((error) => error.name === 'CORS_ORIGINS'));
});

test('production refuses memory-backed sessions', () => {
    for (const SESSION_STORE of [undefined, 'memory', 'redis']) {
        const env = { ...production, SESSION_STORE };
        assert.ok(errorsFor(env).some((error) => error.name === 'SESSION_STORE'));
    }
});

test('complete production configuration passes validation', () => {
    assert.deepEqual(errorsFor(production), []);
});

test('CORS accepts comma-separated absolute origins', () => {
    assert.deepEqual(errorsFor({
        ...production,
        CORS_ORIGINS: 'https://app.kinetic.example, https://admin.kinetic.example:8443',
    }), []);
});

test('CORS rejects hosts, paths, credentials, query strings and malformed entries', () => {
    for (const CORS_ORIGINS of [
        'app.kinetic.example',
        'https://app.kinetic.example/path',
        'https://user:pass@app.kinetic.example',
        'https://app.kinetic.example?debug=1',
        'https://app.kinetic.example,',
        'https://app.kinetic.example,localhost:3000',
    ]) {
        assert.ok(errorsFor({ ...production, CORS_ORIGINS }).some((error) => error.name === 'CORS_ORIGINS'), CORS_ORIGINS);
    }
});

test('production CORS origins must use HTTPS', () => {
    assert.ok(errorsFor({ ...production, CORS_ORIGINS: 'http://app.kinetic.example' })
        .some((error) => error.name === 'CORS_ORIGINS'));
});

test('development may use HTTP origins and keeps the localhost fallback', () => {
    assert.deepEqual(errorsFor({ ...base, CORS_ORIGINS: 'http://localhost:3000' }), []);
    assert.ok(validateEnv(base).warnings.some((warning) => warning.includes('not production')));
});

test('SESSION_STORE only accepts mongo when explicitly configured', () => {
    assert.deepEqual(errorsFor({ ...base, SESSION_STORE: 'mongo' }), []);
    assert.ok(errorsFor({ ...base, SESSION_STORE: 'redis' }).some((error) => error.name === 'SESSION_STORE'));
});

test('numeric deployment settings reject out-of-range and malformed values', () => {
    for (const [name, value] of [
        ['SESSION_MAX_AGE_MS', '10'],
        ['SESSION_MAX_AGE_MS', '1day'],
        ['TRUST_PROXY_HOPS', '-1'],
        ['TRUST_PROXY_HOPS', '17'],
        ['SHUTDOWN_TIMEOUT_MS', '999'],
        ['SHUTDOWN_TIMEOUT_MS', '120001'],
    ]) {
        assert.ok(errorsFor({ ...base, [name]: value }).some((error) => error.name === name), name);
    }
});

test('TRUST_PROXY_HOPS=0 is valid when TLS terminates in the app', () => {
    assert.deepEqual(errorsFor({ ...production, TRUST_PROXY_HOPS: '0' }), []);
});

test('production warns when proxy topology is not explicitly configured', () => {
    assert.ok(validateEnv(production).warnings.some((warning) => warning.includes('TRUST_PROXY_HOPS')));
});

test('long session lifetimes are warned about', () => {
    const result = validateEnv({ ...base, SESSION_MAX_AGE_MS: String(86400000 * 10) });
    assert.ok(result.warnings.some((warning) => warning.includes('longer than seven days')));
});

test('configuration errors never echo credential-bearing values', () => {
    const sentinel = 'private-value-should-not-leak';
    const result = validateEnv({ ...production, CORS_ORIGINS: `https://user:${sentinel}@app.example` });
    assert.ok(!JSON.stringify(result).includes(sentinel));
});
