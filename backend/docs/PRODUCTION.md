# Production Deployment Configuration

This guide covers the production-only settings enforced by `config/env.js`, session persistence, HTTPS, health probes, and shutdown. Invalid configuration fails before the server starts; error messages name variables but never print secret values.

## Minimum production environment

```dotenv
NODE_ENV=production
PORT=5000
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/kinetic
GITHUB_CLIENT_ID=<oauth-client-id>
GITHUB_CLIENT_SECRET=<oauth-client-secret>
GITHUB_WEBHOOK_SECRET=<unique-random-secret>
SESSION_SECRET=<unique-random-secret>
JWT_SECRET=<unique-random-secret>
DID_SEED_SECRET=<unique-random-secret>
CORS_ORIGINS=https://app.example.com,https://admin.example.com
SESSION_STORE=mongo
TRUST_PROXY_HOPS=1
SHUTDOWN_TIMEOUT_MS=10000
```

Generate a separate value for every secret:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Back up `DID_SEED_SECRET` securely. Changing it after identities exist changes the deterministic DID derivation.

## Environment variables

| Variable | Required / default | Validation and purpose |
|---|---|---|
| `NODE_ENV` | Set to `production` for deployment | Enables HTTPS enforcement, secure cookies, and production requirements. |
| `MONGODB_URI` | Required | `mongodb://` or `mongodb+srv://` connection string. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Required | Credentials from the GitHub OAuth app. |
| `SESSION_SECRET`, `JWT_SECRET`, `DID_SEED_SECRET`, `GITHUB_WEBHOOK_SECRET` | Required | Independent random secrets, at least 32 bytes, not placeholders, and not reused. |
| `CORS_ORIGINS` | Required in production | Comma-separated absolute origins. Production entries must use HTTPS and contain no path, credentials, query, or fragment. |
| `SESSION_STORE` | Must be `mongo` in production | Stores sessions in MongoDB rather than process memory. |
| `SESSION_MAX_AGE_MS` | 86,400,000 (one day) | Integer from 60,000 to 2,592,000,000 ms. Values above seven days produce a warning. |
| `TRUST_PROXY_HOPS` | 1 | Integer from 0 to 16. Set to the exact number of trusted reverse proxies; use 0 if Node terminates TLS itself. |
| `SHUTDOWN_TIMEOUT_MS` | 10,000 | Integer from 1,000 to 120,000 ms. The orchestrator grace period must be longer. |
| `PORT` | 5000 | Integer from 1 to 65,535. |
| `FRONTEND_URL` | `http://localhost:3000` in development | Development CORS fallback only. |
| `GITHUB_CALLBACK_URL` | Optional | Absolute HTTP(S) OAuth callback URL matching the GitHub app. |
| `GITHUB_PAT` | Optional | Enables Proof-of-Build verification; without it new contributions cannot be scored. |
| `FLOW_ADDRESS`, `FLOW_CONTRACT_ADDRESS`, `FLOW_PRIVATE_KEY` | Optional | Existing Flow integration settings; configuring a key or contract requires `FLOW_ADDRESS`. |
| `REPOSITORY_SYNC_INTERVAL_MS` | Existing scheduler default | Repository sync interval in milliseconds. |
| `REPUTATION_ALPHA`, `REPUTATION_BETA`, `REPUTATION_GAMMA`, `REPUTATION_DELTA` | Existing scoring settings | Do not change these as part of deployment configuration. |
| `GITHUB_TOKEN_ENCRYPTION_KEY`, `GITHUB_OAUTH_SCOPES` | Optional | Existing GitHub integration settings. |
| `IPFS_PINNING_SERVICE_URL`, `IPFS_PINNING_SERVICE_TOKEN` | Optional | Existing remote IPFS pinning integration. |

## CORS and HTTPS

In development, CORS uses `CORS_ORIGINS` when supplied, otherwise `FRONTEND_URL` and finally `http://localhost:3000`. Production refuses to start without `CORS_ORIGINS`; it never falls back to localhost. CORS matching uses the configured origin allow-list with credentials enabled.

Production origins must use HTTPS, for example:

```dotenv
CORS_ORIGINS=https://app.example.com,https://admin.example.com
```

The server trusts `TRUST_PROXY_HOPS` only in production so Express can evaluate the original protocol behind a reverse proxy. Requests that are not secure receive HTTP 403 with `{"error":"HTTPS is required in production."}`. The server refuses rather than redirects, so it does not replay request bodies over a different transport.

Only `/health` and `/health/ready` are exempt from HTTPS enforcement for load-balancer probes. Set `TRUST_PROXY_HOPS` to match the actual proxy chain. Setting it too high can let clients spoof forwarded protocol headers; setting it too low can make legitimate TLS-terminated requests appear insecure.

## Session cookies and persistence

The session cookie is named `kinetic.sid`, is `httpOnly`, uses `sameSite=lax`, and has the configured `SESSION_MAX_AGE_MS` lifetime. In production it is also `secure`, so browsers send it only over HTTPS.

Development uses Express's in-memory session store unless `SESSION_STORE=mongo` is explicitly selected. Production requires `SESSION_STORE=mongo`. The MongoDB store uses the existing Mongoose connection and a `sessions` collection with an `expiresAt` TTL index. Expired sessions are filtered on reads even if MongoDB's TTL cleanup has not run yet. Sessions therefore survive process restarts and can be shared by multiple backend instances.

The TTL index is created once after the database connection is established, not on each session request. If index creation fails, startup reports the error and exits rather than silently running with an uninitialized persistent store.

## Health checks

- `GET /health` is liveness. It returns HTTP 200 while the process can serve the probe.
- `GET /health/ready` is readiness. It returns HTTP 200 only when MongoDB's connection state is connected; otherwise it returns HTTP 503. The response reports MongoDB and the configured session-store mode.

Use liveness to detect a dead process and readiness to keep an instance with a disconnected database out of service.

## Graceful shutdown

On `SIGTERM` or `SIGINT`, the server:

1. Starts the hard deadline configured by `SHUTDOWN_TIMEOUT_MS`.
2. Stops the repository-sync timer and waits for an active reconciliation to finish.
3. Closes idle HTTP connections and stops accepting new connections; `server.close()` waits for in-flight requests.
4. Stops the background worker and waits for its currently running job.
5. Stops Helia and closes the MongoDB connection.
6. Exits with status 0. A shutdown error or expired deadline exits with status 1.

A second signal does not start a second teardown. Configure the container/orchestrator termination grace period to be longer than `SHUTDOWN_TIMEOUT_MS`.

## Deployment checklist

- [ ] Set `NODE_ENV=production`.
- [ ] Set `CORS_ORIGINS` to the exact HTTPS origins served by the frontend.
- [ ] Set `SESSION_STORE=mongo` and verify the runtime can reach MongoDB.
- [ ] Generate four different secrets; back up `DID_SEED_SECRET`.
- [ ] Configure the GitHub OAuth callback URL and webhook secret.
- [ ] Configure `TRUST_PROXY_HOPS` to match the real network topology.
- [ ] Terminate TLS before traffic reaches the application, or configure Node to terminate TLS directly.
- [ ] Configure liveness and readiness probes separately.
- [ ] Set the orchestrator grace period longer than `SHUTDOWN_TIMEOUT_MS`.
- [ ] Back up MongoDB and verify the session collection's TTL index.

## Common startup failures

| Error | Resolution |
|---|---|
| `CORS_ORIGINS is required when NODE_ENV is production` | Add the comma-separated HTTPS frontend origins. |
| `production browser origins must use HTTPS` | Replace HTTP origins with their HTTPS equivalents. |
| `SESSION_STORE must be set to 'mongo'` | Set `SESSION_STORE=mongo`. |
| `TRUST_PROXY_HOPS` validation error | Set an integer from 0 to 16 matching the trusted proxy count. |
| `SESSION_MAX_AGE_MS` validation error | Set an integer from 60,000 to 2,592,000,000. |
| Mongo session index creation fails | Check MongoDB connectivity and index permissions; the app will not silently fall back to memory sessions. |

The backend's existing scoring, payout, and blockchain integrations are not changed by this deployment configuration.
