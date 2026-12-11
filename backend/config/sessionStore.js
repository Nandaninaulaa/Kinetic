/** MongoDB-backed express-session store for production deployments. */
import session from 'express-session';
import mongoose from 'mongoose';

const schema = new mongoose.Schema({
    _id: { type: String },
    session: { type: mongoose.Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
}, { collection: 'sessions', versionKey: false, minimize: false });

const SessionRecord = mongoose.models.KineticSession || mongoose.model('KineticSession', schema);
let indexesReady;

/** Call once after MongoDB connects; never create indexes on individual requests. */
export function ensureSessionStoreIndexes() {
    if (!indexesReady) {
        indexesReady = SessionRecord.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
            .catch((error) => { indexesReady = undefined; throw error; });
    }
    return indexesReady;
}

function expiryOf(sess, fallbackMs) {
    const cookieExpiry = sess?.cookie?.expires;
    const expiry = cookieExpiry ? new Date(cookieExpiry) : new Date(Date.now() + fallbackMs);
    return Number.isNaN(expiry.getTime()) ? new Date(Date.now() + fallbackMs) : expiry;
}

export class MongoSessionStore extends session.Store {
    constructor({ ttlMs = 86400000 } = {}) {
        super();
        this.ttlMs = ttlMs;
    }

    get(sid, callback) {
        SessionRecord.findOne({ _id: sid, expiresAt: { $gt: new Date() } }).lean()
            .then((row) => callback(null, row?.session ?? null))
            .catch((error) => callback(error));
    }

    set(sid, sess, callback = () => {}) {
        SessionRecord.updateOne({ _id: sid }, {
            $set: { session: sess, expiresAt: expiryOf(sess, this.ttlMs) },
        }, { upsert: true }).then(() => callback(null)).catch(callback);
    }

    destroy(sid, callback = () => {}) {
        SessionRecord.deleteOne({ _id: sid }).then(() => callback(null)).catch(callback);
    }

    touch(sid, sess, callback = () => {}) {
        SessionRecord.updateOne({ _id: sid }, {
            $set: { expiresAt: expiryOf(sess, this.ttlMs) },
        }).then(() => callback(null)).catch(callback);
    }

    length(callback) {
        SessionRecord.countDocuments({ expiresAt: { $gt: new Date() } })
            .then((count) => callback(null, count)).catch(callback);
    }

    clear(callback = () => {}) {
        SessionRecord.deleteMany({}).then(() => callback(null)).catch(callback);
    }
}

export default MongoSessionStore;
