# Developing the server

Run from the workspace root.

```sh
pnpm --filter @bloomshock/server dev
pnpm --filter @bloomshock/server migrate
pnpm exec tsc -p apps/server
pnpm exec vitest run apps/server
```

A local process without `DATABASE_URL` uses the memory store. Production requires Postgres, `JWT_SECRET`, `SERVER_SECRET`, and `REVENUECAT_WEBHOOK_AUTH`. The API applies migrations under a Postgres advisory lock before accepting traffic or starting workers. Run the migration command separately when you need to apply the schema without starting the API.

The first boot creates Season 1 and its Treasury. Set `SEASON_ONE_START_MS` to schedule its start using Unix milliseconds. Later boots keep the stored dates. Startup and the rollover worker settle completed 30-day seasons before opening their successors. Each settlement records final Championship and Guild Cup standings and posts the Suncoin-to-Legacy conversion in the same transaction as the next season.

Set `REDIS_URL` for BullMQ delivery, the push segment index, and event notifications. The index rebuilds from SQL, and dispatch checks caps and preferences in SQL before reserving deliveries. Core HTTP routes and SQL-backed event polling continue during a Redis outage.

Set `ASN_DB_PATH` to a local GeoLite2-ASN MMDB file for web SOS verification. In Swarm, place the file in the `asn_data` volume on API nodes and use its container path under `/geoip`. Set `TRUST_PROXY=1` behind the single Caddy hop. Keep direct access to the Swarm API private so incoming forwarding headers pass through Caddy.

Ranked Daily Storm accepts unattested attempts by default. Set `DAILY_STORM_ATTESTATION_GATEWAY_URL` to the verification gateway's HTTPS origin and share `DAILY_STORM_ATTESTATION_SECRET` with the gateway. The API authenticates `/v1/attestation/challenge` and `/v1/attestation/exchange`, then forwards the bearer token and request to the gateway's `/v1/daily-storm/attestation/challenge` and `/v1/daily-storm/attestation` routes. The gateway verifies device evidence and issues an account-bound assertion. Clients send it in the reveal body's `attestation` string or the `X-Device-Attestation` header. Enable `DAILY_STORM_REQUIRE_ATTESTATION=true` once clients can obtain assertions from the gateway.

Set `TESTER_BUILD_TOKEN` to the Firebase build marker and send it as `X-Bloomshock-Tester-Build` on guest issuance. Marked guests have a separate device-key namespace and receive `internalTest: true`. Set `TESTER_ONLY_GUESTS=true` on a tester-only API to require the marker on all guest requests.

Set `TEST_DATABASE_URL` to include the multi-connection Postgres tests. They create and drop a dedicated schema. Other SQL tests reuse a migrated PGlite database per test file and reset its data between harnesses. The empty-schema test applies all migrations from scratch.

## Rewarded ads

- `POST /v1/ads/start` requires a session and `{ placement, plantId? }`. Incubator ads require `plantId`. An optional `Idempotency-Key` replays the original response. The response includes `attempt_id`, `placement`, `status`, `ssv_custom_data`, `remaining_caps` (`global` and `placement`), and `expires_at` in Unix milliseconds. Pass `ssv_custom_data` directly to the AdMob SDK as a string. At a daily limit, the API returns `429 AD_REWARD_CAP_REACHED`.
- `POST /v1/ads/client-complete` requires a session and `{ attempt_id }`. It records the owner's client callback and reports the current attempt state. Delivery requires a verified AdMob receipt.
- `GET` or `POST /v1/webhooks/admob-ssv` takes the AdMob query. Forward the original query and parameter order through proxies. Set `ADMOB_SSV_VERIFY_SIGNATURE=true` for Google signature verification. The server verifies the UTF-8 percent-decoded query before `&signature=`, preserving literal `+` characters. The last two parameters must be `signature` and `key_id`, in that order. The server caches verifier keys for up to 24 hours and returns `503` if it cannot fetch keys. `ADMOB_SSV_SECRET` enables authorization through `X-AdMob-SSV-Secret`. With this authorization, `POST` can carry AdMob fields in a JSON body instead of a query. If the callback supplies a top-level `user_id`, it must match the account in `custom_data`. Either configured method can authorize the request. Production requires signature verification to be enabled at startup. Development and tests accept unsigned requests when neither method is configured. Set `ADMOB_SSV_REQUESTS_PER_MINUTE` to adjust the separate per-IP callback limit (default 1,200).
- `GET /v1/sync/delta` reconciles the caller's pending receipts before reading balances and inventory. Compensation appears in `notifications` once per attempt and in the event outbox under `ad_reward_compensated`.
- `GET /v1/admin/ad-rewards/:userId` requires `X-Admin-Api-Key` and returns `attempts`, newest first, with the intended and delivered rewards and sanitized receipts. Set `ADMIN_API_KEY` to a value distinct from the other secrets. Production requires at least 32 characters when the key is configured. Requests are rejected when the key is unset.

## Add a domain feature

- **Tables.** Put the row interface and table definition in the closest file under `src/store/tables`. Keep the registry and migration in sync. For example, add a nullable timestamp with `finished_at: { type: "n", nullable: true }` and an SQL `safe_uint` column. Use a new numbered migration after the initial migration has been applied to a shared database.
- **Services.** In your domain file under `src/services`, accept the injected dependencies and run the transition inside `store.transaction(async tx => { ... })`. For a harvest, lock accounts and wallets with `lockEconomyAccounts(tx, [accountId])`, then load the plant with `tx.get('plants', plantId, { forUpdate: true })`. Keep the account and bed/plant IDs ascending, then lock raids, auctions, guilds, and remaining records. Use the engine for calculations and call `applyPostings(tx, batch, postings)` for balances. Pass `walletAccount(id)` to engine operations that accept a ledger account name. The store may retry a transaction, so put external calls in outbox jobs.
- **Routes.** Add your route to the existing `RoutePlugin` in `src/routes`, using a JSON schema for each input. For example, a garden read can call `requireAuth(request).id`. Social actions also call `requireHandle(account)`. Economy POSTs without a natural key use `idempotencyKey(request, bodyKey)` and `withIdempotency(tx, options, mutate)` in the mutation transaction. Pass the validated body with the key field removed.
- **Jobs.** Register periodic work in the domain job array included by `worker.ts`. Use `appendJob` inside the mutation transaction for external delivery, and deduplicate execution by outbox ID.
- **Events.** Append SSE events near the end of a mutation with `appendEvent(tx, deps.clock, { accountId, topic: 'shop.purchased', payload: { seedId } })`. Publish only client-visible fields. Readers resume by ID; Redis messages wake readers and the SQL outbox holds the events. For WebSocket or hijacked responses, preserve the time header set by the app.
- **Telemetry.** Call `writeTelemetry(tx, deps.ids, 'app', { ...envelope, event: 'first_harvest', properties: { plant_id: plantId }, balance_delta: [] })`. The envelope carries account, cohort, server time, config version, and transaction ID. The telemetry package validates fields before storage.
- **Tests.** Use `const h = await createHarness({ store: 'pglite' })`, obtain a session with `await h.guest()`, and call routes via `h.authed(guest, { method: 'GET', url: '/v1/me' })`. Switch to `store: 'memory'` for fast domain iteration, use `h.clock.advance(ms)` for timers, and use `h.grant(guest, 100)` for test funds.

### Launch endpoint configuration

Production requires `ADMOB_SSV_VERIFY_SIGNATURE=true` and `ADMOB_AD_UNIT_MAP` with all six placements. Each placement takes one full live ad unit ID or an array of IDs. IDs must be distinct across placements. Replace the Swarm placeholders before launch and retain the single quotes around the JSON in the Bash-sourced `.env`.

```json
{"harvest_bonus":["ca-app-pub-123/101","102"],"incubator_boost":"201","contract_fragment":"301","post_raid_shield":"401","restock_peek":"501","shatter_seed":"601"}
```

Sync repeats `pendingAdCompensations` until the client acknowledges their attempt IDs at `POST /v1/ads/compensations/ack`.

Replay export uses FFmpeg on PATH and a writable `REPLAY_STORAGE_DIR` (default `/data/replays`). Swarm mounts a local named volume on the single VPS so both API replicas serve the same files. The production image includes DejaVu Sans. Set `REPLAY_FONT_PATH` to use another font file in a local environment. `PUBLIC_BASE_URL` defaults to `https://bloomshock.the9grounds.com`. This host serves replay pages and forwards `/v1/` and `/media/replays/` to the API. `MODERATION_EMAIL` defaults to `moderation@bloomshock.the9grounds.com`.

The public dare PNG endpoint and replay exports use the same flora sprites. To regenerate the bundled art after a source SVG change, run `python apps/server/tools/build-raster-assets.py <DejaVu-font-directory>` from the repository root with Pillow and resvg-py installed.

The export API returns a job to poll until ready. `REPLAY_STORAGE_MAX_BYTES` defaults to 1 GiB for the shared volume and `REPLAY_RETENTION_MS` defaults to 30 days. Export workers reserve capacity before rendering and the retention worker removes expired media and stale orphan files. Successful media responses allow private caching for up to five minutes and require revalidation after that.

API rate limits use Redis when `REDIS_URL` is set. Guest issuance and public deletion requests each have a separate per-IP limit. Configure them with `GUEST_ISSUANCE_REQUESTS_PER_MINUTE` (default 20) and `ACCOUNT_DELETION_REQUESTS_PER_MINUTE` (default 5).

When `GACHA_ALLOWED_REGIONS` is set, configure `TRUST_PROXY=1` and the immediate proxy addresses in `GACHA_TRUSTED_PROXY_IPS` to accept `GACHA_COUNTRY_HEADER` (default `cf-ipcountry`). The proxy must replace client-supplied values. `GACHA_LAUNCH_REGION` supplies an explicit fallback for requests without trusted country data.

### Account deletion operations

Review pending web requests at `GET /v1/moderation/account-deletion-requests` with `X-Moderation-Authorization`. After verifying ownership, post `{ "accountId": "…" }` to `/v1/moderation/account-deletion-requests/:requestId/resolve`. To close an unverified request, submit a `resolution` of `ownership_unverified`, `account_not_found`, or `withdrawn`. The queue supports filtering by status. Verification revokes access and clears the contact details. The scheduled job records completion when the account reaches its 30-day purge deadline.

The purge deletes private account data and detaches retired world-discovery serials from owners without resetting the counters. It retains a disabled account reference for financial, abuse and shared-game audits. Monitor operator alerts for overdue purges and web requests awaiting verification.
