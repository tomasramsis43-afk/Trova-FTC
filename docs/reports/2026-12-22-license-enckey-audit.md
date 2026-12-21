# Audit: license activation → server-held data key (encKey)

- Date: 2026-12-22. Repo `/home/user/Trova-FTC`, branch `claude/focused-bohr-ji6ha2`. The clone is shallow, so git history before the import commit `65bc701` could not be checked.
- Scope: this audit only read code. No tracked file was changed. This report is the only file written.
- Secrets: no real secret values appear in this report. The only literal secrets in the repo are placeholders: test fallbacks such as `test-license-secret-***` and `REPLACE_WITH_***` in `server/.env.example`. One real hard-coded default credential (the desktop admin password) is noted, masked, in §5.

## ملخص تنفيذي (عربي)
- مفتاح تشفير البيانات اليوم = `PBKDF2-SHA256(clientId + "::" + LICENSE_SECRET, "center-app-storage-salt-v1", 150000, 32)`. يعتمد على **clientId** (أول 8 حروف من الكود) وعلى **LICENSE_SECRET**، ولا يعتمد على الكود كاملاً ولا على تاريخ الانتهاء. معنى هذا أن تجديد الكود لا يغيّر المفتاح.
- لذلك نقدر نحذف شاشة التفعيل ويستمر قراءة كل البيانات القديمة بدون إعادة تشفير، بشرط واحد: السيرفر يسلّم **نفس 32 بايت بالضبط** بعد تسجيل الدخول.
- الطريقة الآمنة: نحسب المفتاح مرة واحدة، ونخزّنه كسر جديد `DATA_KEY_V1`، ونتأكد بفك عيّنات حقيقية من البيانات، وبعدها نحذف مسار التفعيل.
- اكتشافات خطيرة اليوم:
  - أي شخص يعرف كود الترخيص يحصل على مفتاح التشفير الخام بدون أي حساب.
  - الكود نفسه محفوظ نصاً في `localStorage`.
  - نسخة سطح المكتب تستخدم كوداً ثابتاً واحداً، فالمفتاح واحد لكل الأجهزة ومحفوظ بجانب البيانات.
  - تغيير `LICENSE_SECRET` يقفل كل البيانات نهائياً.

---

## 1. Every usage of the key or license key

Roles used in the table: **D**=derive, **T**=transmit, **S**=store, **C**=cache, **E/Dc**=encrypt/decrypt, **G**=guard/test.

### Server (cloud, Node/Express + Postgres)
| File:line | Role | Notes |
|---|---|---|
| `server/license.js:13-17` | config | Reads `LICENSE_SECRET` from env. The server calls `process.exit(1)` if it is missing, so the whole server depends on it. |
| `server/license.js:21-36` | parse | Base32-decodes the license code. |
| `server/license.js:41-45` | **D** | `deriveEncryptionKeyRaw(clientId)` computes `pbkdf2Sync(clientId + '::' + LICENSE_SECRET, 'center-app-storage-salt-v1', 150000, 32, 'sha256')`. |
| `server/license.js:53-59` | verify | Checks the license signature: `HMAC-SHA256(LICENSE_SECRET, payload[0..16])[0..10]` compared with `timingSafeEqual`. |
| `server/license.js:60-65` | parse | Payload layout: `clientId` is bytes 0-8 (trimmed), expiry is bytes 8-16 as `YYYYMMDD`. Expiry uses the server's local TZ, 23:59:59. |
| `server/license.js:74-75` | **D/T** | Returns `{valid, clientId, expiryDate, encKey: base64(32 bytes)}`. |
| `server/routes/auth.js:9` | import | |
| `server/routes/auth.js:424-458` | **T** | `POST /api/license/validate` is **unauthenticated** (only `licenseLimiter`, 30 per 15 min per IP). It records the device binding (`license_bindings` / `license_activity`) and then calls `res.json(result)`. The **raw encKey goes to anyone who has a valid code.** |
| `server/rate-limiters.js:13-17` | guard | `licenseLimiter`. |
| `server/schema.sql:341-365` | S | `license_bindings` (client_id PK, IP, fingerprint) and `license_activity`. No key is stored here, but `client_id` values in this table tell you which keys exist. |
| `server/schema.sql:38-44` | ciphertext | `kv_store.value` holds `ENC1:`/`ENC2:` strings. |
| `server/schema.sql:122-124` | ciphertext | `client_records.enc`. |
| `server/schema.sql:171-174` | ciphertext | `collection_records.enc`. |
| `server/schema.sql:285-288` | ciphertext | `app_backups.enc` (full backup, encrypted). |
| `server/schema.sql:70+` | **plaintext** | `clients_rows` is an indexed **plaintext** copy of client data. It is filled from the `plain` field: `server/routes/records.js:371-391, 652-660` and `frontend/js/storage-sync.js:2096, 2272`. The encKey does not protect this data. |
| `server/routes/records.js:157-171` | G | `wouldDowngradeEncryption`: the server refuses to overwrite an `ENC1:`/`ENC2:` value in `kv_store` with plaintext. It checks the prefix only and never decrypts. |
| `server/sw.js` | n/a | Not present. The service worker is `frontend/sw.js` (see Frontend). |
| No other server file | — | The server never decrypts. No `createDecipheriv` or `subtle.decrypt` exists in `server/` outside `license.js`. |

### Electron desktop (local API on 127.0.0.1:17532)
| File:line | Role | Notes |
|---|---|---|
| `electron-desktop/local-api.js:38` | D | `LIC_PREFIX = 'ftc2-local-storage-salt-v1'`. This salt is **different** from the cloud salt. |
| `electron-desktop/local-api.js:111, 123` | S | `F.license = <userData>/data/license.json`, loaded into `db.license`. |
| `electron-desktop/local-api.js:349-372` | **D/S/T** | `POST /api/license/validate`. On first call: `encKey = pbkdf2Sync(normalizedCode, LIC_PREFIX, 150000, 32, 'sha256')`, then writes `{key: code, encKey, clientId:'LOCAL-…'}` **in plaintext** to `license.json`, next to `kv.json` and `records/*.json`. It accepts only the same code afterwards. It returns encKey with no auth. |
| `electron-desktop/local-api.js:90-100` | S | `writeJson` uses default file permissions, so files are readable by any local user with access to `userData`. |
| `electron-desktop/main.js:23, 2371` | S | `userData` is forced to `C:/Program Files/FTC2/data`, and `dataDir` is `…/data`. |
| `frontend/js/offline-boot.js:14-24` (loaded by `frontend/app.html:13`) | **S** | If `appLicenseKeyV1` is empty, it seeds the constant code `FTC2LOCALOFFLINE`. So on desktop the encKey is a **constant that anyone can derive from the source**, and it is the same on every install unless someone typed a different code first. |

### Frontend (shared by web and desktop)
| File:line | Role | Notes |
|---|---|---|
| `frontend/js/core-utils.js:111` | S | `LICENSE_STORAGE_KEY = "appLicenseKeyV1"`: the **license code in plaintext in localStorage**. |
| `frontend/js/core-utils.js:115` | S | `LICENSE_CACHE_KEY = "appLicenseCacheV1"`: `{expiryDate, clientId, cachedAt}`. In legacy versions it also held `encKeyRaw`. |
| `frontend/js/core-utils.js:116` | S (memory) | `let ENC_KEY = null`: the in-memory `CryptoKey`. |
| `frontend/js/core-utils.js:179-210` | **T** | `validateLicenseKey()` POSTs `{licenseKey, deviceFingerprint}` to `/api/license/validate` and returns `encKeyRaw: data.encKey`. |
| `frontend/js/core-utils.js:262-288` | **E** | `encryptValue`: fail-closed. Throws `ENCRYPTION_BLOCKED` when `ENC_KEY` is missing. |
| `frontend/js/core-utils.js:289-305` | **Dc** | `decryptValue`: returns non-`ENC` strings as-is (legacy plaintext) and throws when there is no key. |
| `frontend/js/core-utils.js:384-390` | S | IndexedDB DB `ftc2-kv-cache-db` v5, store `encKey`, record `'main'`. One key per origin, shared by every user of that browser profile. |
| `frontend/js/core-utils.js:440` | S | Creates the `encKey` object store on upgrade. |
| `frontend/js/core-utils.js:463-476` | **S** | `_persistEncryptionKey`: puts the non-extractable `CryptoKey` into IndexedDB. |
| `frontend/js/core-utils.js:477-490` | S | `_readStoredEncryptionKey`. |
| `frontend/js/core-utils.js:491-504` | S | `_clearStoredEncryptionKey`. Its only caller is `permissions-sound.js:209`; **logout does not clear it.** |
| `frontend/js/core-utils.js:509-522` | **S/D** | `_migrateLegacyEncKeyRaw`: imports a legacy `encKeyRaw` from localStorage into IndexedDB and then strips it. |
| `frontend/js/core-utils.js:806-818` | E/Dc/C | `_recordsSnapWrite`/`_recordsSnapRead`: encrypted snapshots in the IndexedDB `kv` store. |
| `frontend/js/app-boot.js:628-646` | **S/E** | `activateAndStart(encKeyRaw,…)`: `importKey('raw', …, AES-GCM, extractable=false)`, persists to IndexedDB, writes metadata to `appLicenseCacheV1`, then calls `ensureServerLoginThenStart()`. **The key is set before login.** |
| `frontend/js/app-boot.js:650-657` | S | `activateAndStartWithStoredKey`: offline path. IndexedDB first, then legacy migration. |
| `frontend/js/app-boot.js:660-678` | T/S | License form submit: validate, save the code to `appLicenseKeyV1`, then activate. |
| `frontend/js/app-boot.js:244-288` | flow | `ensureServerLoginThenStart`: either resumes the saved token or shows the login screen. |
| `frontend/js/app-boot.js:600-616` | flow | Offline login via `tryOfflineLogin` uses the IndexedDB key that is already loaded. |
| `frontend/js/boot.js:41-60` | flow | If there is no `crypto.subtle`, shows an HTTP warning and starts without a key. Writes then fail closed. |
| `frontend/js/boot.js:62-96` | **T/flow** | Boot reads the stored code, validates it with the server, and calls `activateAndStart`. On `networkError` it falls back to the IndexedDB key if the cached expiry has not passed. Otherwise it shows `#license-screen`. |
| `frontend/js/auth-licensing.js:119-127, 202-210` | flow | WebAuthn and password login set the token. Neither touches the encKey. |
| `frontend/js/auth-licensing.js:216-241` | other | Offline password hash (PBKDF2 100k, random salt). This is not the data key. |
| `frontend/js/permissions-sound.js:180-235` | **T/S** | Fatal-decrypt screen. "Clear temp key" removes `appLicenseCacheV1`, legacy **`appFallbackEncKeyV1`** and the IndexedDB key. "Enter old license code" POSTs to `/api/license/validate` and stores the code. This exists because **data can be encrypted under more than one key**. |
| `frontend/js/permissions-sound.js:310-322` | E/Dc/C | Reception-own encrypted cache in IndexedDB. |
| `frontend/js/undo-redo.js:253-256` | UI gate | Shortcuts are disabled while `#license-screen` is visible. This is the only coupling. |
| `frontend/js/storage-sync.js:139, 470, 749, 836, 1236, 1417, 1904, 2096, 2228, 2272` | **E/Dc** | All `kv`, records and client sync, plus conflict decrypt. |
| `frontend/js/backup-restore.js:59, 76, 343` | **E/Dc** | Server backups (`/api/backups`) are encrypted with encKey. Local downloads (`downloadFullBackup`, l.18) are **plaintext JSON**. |
| `frontend/js/clients-alerts-overview.js:158` | Dc | |
| `frontend/js/gdrive-backup.js:203, 255` | — | Uses SHA-256 for change detection only. GDrive backup content is plaintext JSON, so it does not depend on the key. |
| `frontend/js/i18n-en.js:787` | text | |
| `frontend/sw.js:96-128` | C | The service worker caches only **GET** requests. `/api/license/validate` is a POST, so it is never cached. GET `/api/*` with an `Authorization` header is network-only. GET `/api/*` **without** that header is cached in `RUNTIME_CACHE`. That matters for any new key endpoint (§5). |
| `frontend/app.html` | UI | `#license-screen`, `#license-form`, `#license-key-input`. |

### Tests
| File:line | Role |
|---|---|
| `server/tests/license.test.js:5, 12, 32-110` | Builds codes with the test secret. Asserts `encKey` is present on success and absent for expired, forged, tampered or empty codes. |
| `server/tests/security-encKey-storage.test.js:47-236` | Static guards that no `encKeyRaw` reaches localStorage. IndexedDB helpers. `_migrateLegacyEncKeyRaw`. `activateAndStart` writes only metadata. |
| `server/tests/{auth,permissions,security-hardening,storage-dedupe,review-fixes}.test.js` | Set `LICENSE_SECRET` because `license.js` exits without it. |
| `server/tests/storage-dedupe.test.js:21`, `rejected-edits.test.js:51-90` | Stub `encryptValue` and `ENC2:` values. |

---

## 2. Exact data flow

**Key derivation (cloud):**
```
licenseCode (Base32, ≥26 bytes) → payload[0..16] | sig[16..26]
clientId  = payload[0..8].trim()      expiry = payload[8..16] (YYYYMMDD)
encKey    = PBKDF2-HMAC-SHA256(password = clientId + "::" + LICENSE_SECRET,
                               salt = "center-app-storage-salt-v1" (utf8),
                               iterations = 150000, dkLen = 32)
```
- The key depends only on `(clientId, LICENSE_SECRET)`. A renewed code with the same `clientId` gives the **same key**.
- A different `clientId` gives a different key.
- Changing `LICENSE_SECRET` changes **every** key.

**Key derivation (desktop):** `PBKDF2-SHA256(password = normalizedCode, salt = "ftc2-local-storage-salt-v1", 150000, 32)`. In practice the code is `FTC2LOCALOFFLINE`. Desktop and cloud keys are never the same.

**Transport:**
1. The server returns `encKey` base64 in the JSON body of the unauthenticated POST.
2. The browser runs `importKey('raw', AES-GCM, extractable:false, ['encrypt','decrypt'])`.
3. The key goes into the global `ENC_KEY` and into IndexedDB `ftc2-kv-cache-db/encKey/'main'`.

**Ciphertext format (`core-utils.js:265-305`):**
- `ENC2:` + base64( IV[12 random bytes] ‖ AES-256-GCM( gzip(utf8(JSON)) ) ‖ tag[16] ). WebCrypto appends the tag. No AAD.
- `ENC1:` is the same without gzip. It is a fallback and a legacy format.
- Any string without an `ENC` prefix is treated as legacy plaintext and returned as-is.
- There is **no key id/version** in the format.

**Where ciphertext lives:**
- **Server:** `kv_store.value` (settings, appLang, zakatAdjustments, users, …), `client_records.enc`, `collection_records.enc` (vaultTx, journalDE, purchases, … per `ALLOWED_COLLECTIONS`) and `app_backups.enc`.
- **Browser IndexedDB:** `kv` (server value cache and `recordsSnap::*` / `clientRecordsSnap::*` / `clientRecordsCache::<user>` snapshots), `pending`, `pendingRecords`, `rejectedEdits`. All hold `ENC…` strings.
- **Desktop:** `data/kv.json`, `data/client-records.json`, `data/records/*.json`, `data/backups.json`.
- **Not encrypted:** `clients_rows`, which is a server plaintext mirror of clients. Local and GDrive backup files are plaintext JSON.

---

## 3. What breaks if activation is removed and the same bytes are delivered after login

Using the same 32 bytes means **no ciphertext changes**. Decryption keeps working as long as each item was written with that key (see §4 about mixed keys). These code paths must change:

**Server**
1. Add an authenticated endpoint such as `POST /api/crypto/data-key` (`requireAuth`, `Cache-Control: no-store`, rate-limited). It returns `{kid:'v1', key:<base64>}` from a new secret `DATA_KEY_V1`. Use POST, or a GET that always carries `Authorization`, so that `sw.js` never caches it.
   - Choice A: return the key inside the `/api/auth/login`, `webauthn/login-verify`/`login-2fa`, `magic-link/verify` and QR-login responses.
   - Choice B (recommended): use one dedicated endpoint that is called after any successful auth. It is one choke point.
2. `server/license.js`: stop calling `deriveEncryptionKeyRaw` at runtime. Keep it only inside a one-off script that computes `DATA_KEY_V1`. Then remove `process.exit` on a missing `LICENSE_SECRET`, or keep `LICENSE_SECRET` only during the transition.
3. `server/routes/auth.js:424-458`: remove `/api/license/validate`, or return 410. During the transition, keep it but **stop returning `encKey`**. Old clients then show the license screen, so ship the frontend first (§6).
4. `license_bindings` / `license_activity`: keep for history or drop later. Device-binding alerts are currently tied to the license.
5. `server/rate-limiters.js`: retire `licenseLimiter` and add a limiter for the key endpoint.
6. Logging: make sure the central error handler, `conflictLogger` and request logging never log the response body of the key endpoint.

**Frontend**
1. `boot.js:62-96`: remove the license gate. Boot should go straight to `ensureServerLoginThenStart()`. Keep the offline fallback that uses the IndexedDB key; gate it on a valid saved session instead of `cachedExpiry`.
2. `app-boot.js:628-646`: replace `activateAndStart(encKeyRaw, expiry, clientId)` with `loadDataKeyAfterLogin()`. This calls the new endpoint with the Bearer token, imports the key as non-extractable, persists it to IndexedDB, and must run **before** `startApp()`/`loadData()`.
3. `app-boot.js:244-288`: on the saved-token path, fetch the key (or use the IndexedDB key if offline) before `startApp()`.
4. Fetch the key before `startApp()` on every login path:
   - `app-boot.js:590-626` (password and offline)
   - WebAuthn: `app-boot.js` ~l.318 and `auth-licensing.js:119`
   - password: `auth-licensing.js:202`
   - magic-link handler
   - QR-login handler
5. `app-boot.js:660-678`: delete the `#license-form` submit handler. Delete `LICENSE_EXPIRY_DATE` and the dashboard expiry reminders that read it (grep `LICENSE_EXPIRY_DATE`).
6. `core-utils.js:111, 115, 179-210`: delete `validateLicenseKey`, `LICENSE_STORAGE_KEY`, and the `appLicenseCacheV1` use (or keep only `{cachedAt}`). Add a one-time cleanup that removes `appLicenseKeyV1`, `appLicenseCacheV1` and `appFallbackEncKeyV1` from localStorage. Keep `_migrateLegacyEncKeyRaw` for one release only.
7. `core-utils.js:266`: update the error text, which says "activate the license".
8. `permissions-sound.js:180-235`: the fatal-decrypt screen's "Enter old license code" button calls the removed endpoint. Replace it with "re-fetch key from server" plus support contact. It is only needed if mixed keys exist (§4).
9. `offline-boot.js` and `app.html:13`: remove the constant-code seeding. On desktop, `local-api.js` needs its own key source (below).
10. `undo-redo.js:253-256`, `auth-licensing.js:158-163` (`showServerLoginScreen` defers to `#license-screen`) and `app.html`: remove the `#license-screen` markup and its gates. If the element is left hidden, the gates become no-ops.
11. `sw.js`: bump `CACHE_VERSION` so clients receive the new JS.
12. Logout (`boot.js:118-140`): decide on the policy (§5). The recommendation is to clear the IndexedDB key on explicit logout when no pending queue exists.

**Electron `local-api.js`**
- Keep `license.json.encKey`: it is the existing key, so no re-encryption is needed. Rename the concept to `dataKey`.
- Serve it from an auth-protected local endpoint, the same contract as the cloud.
- Stop requiring a code. On a fresh install, if no `license.json` exists, keep generating the *legacy constant-derived* key only if you need compatibility with imported data. Otherwise generate `crypto.randomBytes(32)`.
- Protect the file with Electron `safeStorage` (DPAPI on Windows).

**Tests to update**
- `license.test.js`: drop the `encKey` assertions or delete the file.
- `security-encKey-storage.test.js:203-236`: rewrite the `activateAndStart` cases into `loadDataKeyAfterLogin`.
- Remove `LICENSE_SECRET` env shims once `license.js` no longer exits.

---

## 4. Per-client and multi-tenant implications

- **Which key a deployment gets.** The schema has no tenant column, so each cloud deployment (one Postgres) serves **one centre**. But the key is chosen *by whichever license code the browser enters*, not by the deployment. If two different `clientId` codes were ever activated against the same deployment, for example a test code, a re-issued code with a new clientId, or a code for another centre, then some rows may be encrypted under key A and others under key B. Every browser then fails to decrypt part of the data. The fatal-decrypt screen's "enter old license code" button (`permissions-sound.js:211-230`) suggests this has already happened at least once.
- **How to check.** `SELECT client_id, first_seen_at, last_seen_at FROM license_bindings` lists every clientId ever validated on that deployment, which means every candidate key. The migration must test *each* candidate against *each* ciphertext row (§6).
- **Renewals.** A renewal with the same clientId and a new expiry gives the same key, so renewals are safe.
- **One shared secret for all centres.** If several centres run separate deployments with the **same `LICENSE_SECRET`**, then anyone holding a valid code for centre X can derive centre Y's key once they know Y's clientId (8 chars, which may be guessable). The new design should use **independent random keys per deployment**. The existing data still needs the derived v1 key.
- **Desktop.** Every install that kept `FTC2LOCALOFFLINE` shares one public key. Desktop encryption therefore gives no confidentiality against anyone who has the source. It still blocks casual reading of the files.
- **Inside a centre.** The key is one per origin and is given to **every** authenticated role, including reception. Role restrictions are enforced only by which ciphertext the server sends, not by cryptography. The new design keeps this property. It is acceptable only if the server-side visibility filters are correct.

---

## 5. Security risks of the proposed design and mitigations

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Today: the key leaks without login.** Anyone with the license code can POST `/api/license/validate` and receive raw key bytes. The code also sits in plaintext in `localStorage` (`appLicenseKeyV1`), so any same-origin XSS can read the code and fetch the raw key. That bypasses the non-extractable IndexedDB hardening. | The proposed design fixes this. Release the key only to an authenticated session and remove the stored code. |
| R2 | The server holds the key, so the server is no longer "zero-knowledge". Note that this is **already untrue**: the server can derive every key from `LICENSE_SECRET`, and `clients_rows` is plaintext. | State it honestly in the docs. Keep `DATA_KEY_V1` only in the hosting secret store (Render env or a KMS), never in the DB, git or logs. Restrict who can read env vars on the host. Later option: wrap the key with KMS and unwrap it at boot. |
| R3 | A stolen session token gives the key. | Short-lived tokens and the existing 2FA. Return the key only on an endpoint that requires a fresh session (for example issued less than N hours ago). Rate-limit it and audit-log each release (user, IP, time; never the key). Alert on unusual volume. |
| R4 | XSS can use the in-memory key (it can call `encrypt`/`decrypt` but cannot export the bytes). | Keep `extractable:false`. The CSP is already strict (helmet, no inline scripts). Never put the base64 key in any global variable or storage. Discard the raw bytes right after `importKey`. |
| R5 | The key stays at rest in IndexedDB after logout, and offline login can use it. | Clear `encKey/'main'` on explicit logout if the pending queues are empty. On shared web PCs, persist the key only for desktop (`IS_DESKTOP_LOCAL`) or when the user picks "trusted device". |
| R6 | The service worker could cache the key response. | Use POST, or GET with `Authorization` (`sw.js:116-128` already skips those). Also send `Cache-Control: no-store` and `Pragma: no-cache`. Add a unit test that the key endpoint never goes into `RUNTIME_CACHE`. |
| R7 | **Key loss means total data loss.** Today the key is recoverable as long as `LICENSE_SECRET` and the clientId are known. After the move, `DATA_KEY_V1` is the only root. | Before go-live: store `DATA_KEY_V1` offline in two places (a password manager plus a sealed paper or USB copy held by the owner). Write down the clientId(s) and the derivation recipe. Keep the plaintext local and GDrive backups as an independent recovery path. Run a restore drill. |
| R8 | **Changing `LICENSE_SECRET` today silently changes every key.** | After migration the data key is decoupled from `LICENSE_SECRET`. Add a startup self-test that decrypts a known canary row (`kv_store['__keycheck']`, `ENC2:` of a fixed string) and refuses to serve key requests on mismatch. |
| R9 | No way to rotate keys: the format has no key id. | Add the format `ENC3:<kid>:<b64>` for new writes. Keep reading `ENC1`/`ENC2` with `kid=v1`. The endpoint returns a keyring `{current:'v2', keys:{v1,v2}}`. A background re-encrypt job can then rotate later and **optionally**. That rotation is not needed for this change. |
| R10 | Logging or telemetry leaks the key. | Never `console.log` the response. Exclude the route from request or body logging and from Sentry breadcrumbs or bodies. Grep CI for `encKey|DATA_KEY` inside log calls. Mask in error handlers. |
| R11 | Desktop: the key file is plaintext next to the data, and the key is a public constant. A hard-coded default admin password (`DEFAULT_ADMIN`, masked `1*****`, `local-api.js:39`) is a related concern. | Use `safeStorage.encryptString` for `license.json`. Generate a random key on fresh installs. Force an admin password change on first run. |
| R12 | Mixed keys (see §4) are found only after cut-over. | Run the pre-migration scan in §6. Do not remove the legacy path until 100% of rows decrypt with `DATA_KEY_V1`, or the rest are re-encrypted. |
| R13 | Concurrency or flags: an old cached frontend still calls `/api/license/validate`. | Ship the frontend first and bump `CACHE_VERSION`. Keep the old endpoint returning the key, behind requireAuth if possible, for one release. Then remove it. |
| R14 | Weak "fail-open" when no key is present. | Keep `encryptValue` fail-closed and keep the server's `wouldDowngradeEncryption`. Extend that downgrade guard to `client_records` and `collection_records` too; today it covers only `kv_store`. |

---

## 6. Safe migration and verification plan

**Phase 0: inventory (read-only, production)**
1. Record the deployment's `LICENSE_SECRET` presence (do not print it). Run `SELECT client_id FROM license_bindings`.
2. Back up Postgres (snapshot) and export a plaintext backup from an admin browser (`downloadFullBackup`).

**Phase 1: compute the key offline, once**
- Run `node scripts/derive-data-key.js --client-id <ID>` on a trusted machine, with `LICENSE_SECRET` from env. The script must not print the key. It writes `DATA_KEY_V1` straight into the secret manager or a file with mode 600, and prints only the SHA-256 fingerprint of the key (first 8 hex characters).
- Repeat for each clientId candidate.

**Phase 2: verification scan (read-only script against prod or a restored snapshot)**
- For every row in `kv_store`, `client_records`, `collection_records` and `app_backups` whose value starts with `ENC1:` or `ENC2:`, try candidate keys in order. Record which kid decrypts it, counting only (never print plaintext).
- **Pass criterion:** 100% of rows decrypt with exactly one key, and ideally that key is the single `DATA_KEY_V1`. Otherwise report counts per table and per key, then decide: either support a keyring of v1a and v1b, or re-encrypt the minority rows. Re-encryption would be a separate, approved step.
- Add a canary row `kv_store['__keycheck']`.

**Phase 3: automated test (add as `server/tests/data-key-compat.test.js`)**
```js
const crypto = require('crypto'); const zlib = require('zlib');
const { test } = require('node:test'); const assert = require('node:assert/strict');
const SECRET = 'test-license-secret-do-not-use-in-prod', CLIENT = 'CLIENT01';
const oldKey = crypto.pbkdf2Sync(CLIENT + '::' + SECRET, 'center-app-storage-salt-v1', 150000, 32, 'sha256');
// mimic frontend encryptValue (ENC2 = gzip → AES-256-GCM, iv(12)||ct||tag(16))
function enc2(key, s){ const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(s))), c.final()]);
  return 'ENC2:' + Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64'); }
function dec(key, v){ const b = Buffer.from(v.slice(5), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0,12));
  d.setAuthTag(b.subarray(b.length-16)); const p = Buffer.concat([d.update(b.subarray(12, b.length-16)), d.final()]);
  return v.startsWith('ENC2:') ? zlib.gunzipSync(p).toString() : p.toString(); }
test('supplied DATA_KEY_V1 decrypts data written with the license-derived key', async () => {
  const sample = enc2(oldKey, JSON.stringify({ hello: 'عالم', n: 1 }));
  const supplied = Buffer.from(oldKey.toString('base64'), 'base64');   // what the new endpoint returns
  assert.ok(crypto.timingSafeEqual(supplied, oldKey));
  assert.equal(dec(supplied, sample), dec(oldKey, sample));
  // cross-check with WebCrypto (same API the browser uses)
  const k = await crypto.webcrypto.subtle.importKey('raw', supplied, { name: 'AES-GCM' }, false, ['decrypt']);
  const b = Buffer.from(sample.slice(5), 'base64');
  const pt = await crypto.webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0,12) }, k, b.subarray(12));
  assert.equal(zlib.gunzipSync(Buffer.from(pt)).toString(), JSON.stringify({ hello: 'عالم', n: 1 }));
  // negative: different clientId → GCM auth failure
  const other = crypto.pbkdf2Sync('CLIENT02::' + SECRET, 'center-app-storage-salt-v1', 150000, 32, 'sha256');
  assert.throws(() => dec(other, sample));
});
```
Also add:
- an endpoint test: 401 without a token; 200 with a token; `Cache-Control: no-store`; body never logged.
- a frontend vm test: login, then key fetch, then `decryptValue(ENC2 sample)` succeeds.
- a static guard: no `appLicenseKeyV1` writes remain.

**Phase 4: rollout**
1. Deploy the server with the new endpoint and `DATA_KEY_V1`. The old endpoint stays, unchanged.
2. Deploy the frontend: no license gate, key after login, localStorage cleanup, `CACHE_VERSION` bump.
3. Watch for 1-2 weeks: decrypt-failure telemetry (counts only) and fatal-screen hits.
4. Remove `/api/license/validate` and `LICENSE_SECRET` from runtime. Keep `LICENSE_SECRET` archived offline, because it is the recovery path for v1.
5. Desktop release: `local-api` serves the existing `license.json.encKey` after local login and adds `safeStorage`.

**Rollback:** the ciphertext never changes, so you can redeploy the previous build and the old endpoint still works as long as `LICENSE_SECRET` stays set during Phase 4.

---

## 7. Open questions for the owner
1. How many centres or deployments exist, and do they share the **same `LICENSE_SECRET`**?
2. Which clientId(s) are actually in use per deployment? Was more than one code ever activated against the same database, given that the fatal-screen "old license code" button exists?
3. Should the key be released to **all roles** (reception included), or should some roles get a narrower view? Today every role gets it.
4. Offline policy: may the key stay in IndexedDB after logout on web, or only on desktop or trusted devices?
5. Where will `DATA_KEY_V1` live (Render env vs. KMS), and who holds the offline recovery copy?
6. Is the license **expiry** still a business requirement (subscription enforcement)? If yes, move it to a server-side subscription check that is not tied to the data key.
7. Desktop: keep the existing constant-derived key for existing installs (no re-encryption), and use random keys for new installs?
8. Is `clients_rows` (server-side plaintext of clients) acceptable long-term? It weakens the encryption story.
9. Was `LICENSE_SECRET` ever committed in the old frontend? The `core-utils.js:5` comment implies it was in the browser earlier, and this shallow clone cannot confirm. If it was, treat all v1 keys as exposed and plan a real rotation (R9) after this change.
