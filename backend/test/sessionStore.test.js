import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoSessionStore, ensureSessionStoreIndexes } from '../config/sessionStore.js';

let mongo;
let store;

before(async () => {
    const uri = process.env.TEST_MONGO_URI;
    if (!uri) mongo = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    const dbName = 'kinetic_sessions_test_' + randomBytes(6).toString('hex');
    await mongoose.connect(uri || mongo.getUri(), { dbName });
    await ensureSessionStoreIndexes();
    store = new MongoSessionStore({ ttlMs: 60000 });
});

after(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await mongo?.stop();
});

beforeEach(async () => {
    await mongoose.connection.collection('sessions').deleteMany({});
});

function invoke(method, ...args) {
    return new Promise((resolve, reject) => {
        store[method](...args, (error, value) => error ? reject(error) : resolve(value));
    });
}

test('persists a session and retrieves its payload', async () => {
    const value = { cookie: { expires: new Date(Date.now() + 60000) }, user: { id: 'user-1' } };
    await invoke('set', 'sid-1', value);
    assert.deepEqual(await invoke('get', 'sid-1'), value);
});

test('does not return expired sessions', async () => {
    await invoke('set', 'sid-expired', {
        cookie: { expires: new Date(Date.now() - 1000) },
        user: { id: 'expired' },
    });
    assert.equal(await invoke('get', 'sid-expired'), null);
});

test('touch extends expiry without replacing the session payload', async () => {
    const value = { cookie: { expires: new Date(Date.now() + 60000) }, user: { id: 'user-2' } };
    await invoke('set', 'sid-touch', value);
    await invoke('touch', 'sid-touch', {
        cookie: { expires: new Date(Date.now() + 120000) },
        user: { id: 'ignored-on-touch' },
    });
    assert.deepEqual(await invoke('get', 'sid-touch'), value);
});

test('destroy removes a session and clear removes all sessions', async () => {
    const value = { cookie: { expires: new Date(Date.now() + 60000) }, user: { id: 'user-3' } };
    await invoke('set', 'sid-delete', value);
    await invoke('destroy', 'sid-delete');
    assert.equal(await invoke('get', 'sid-delete'), null);
    await invoke('set', 'sid-clear-1', value);
    await invoke('set', 'sid-clear-2', value);
    assert.equal(await invoke('length'), 2);
    await invoke('clear');
    assert.equal(await invoke('length'), 0);
});
