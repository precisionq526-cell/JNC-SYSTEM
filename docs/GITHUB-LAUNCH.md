# GitHub launch

Repository: https://github.com/precisionq526-cell/JNC-SYSTEM

Launch validation on 25 October 2026: an export of the staged source installed with `npm ci`, passed 167 tests and lint, and completed a production build with no `.env.local` or production credentials. The dependency audit reported zero known vulnerabilities. The publication scan found no credential patterns or private/runtime artifacts in the prepared Git index.

The first hosted Linux check identified a Windows-only Arial path for plain-text previews. A bundled Liberation Sans fallback preserves Unicode text when Windows Arial is unavailable; the regression suite now includes 168 cases. Windows installations continue using their existing Arial font.

## What is published

Application source, ordered migrations, synthetic tests, shop design assets, the portable print engine with its license, setup instructions and a CI workflow. Production credentials, customer uploads/proofs, SQLite state, generated PDF.js assets, build output, local reports and workstation-specific settings remain excluded.

Keep the repository private if the project or included shop artwork is not intended for public distribution. This setup does not change repository visibility or grant a new software license.

## Before operating a fresh installation

1. Install Node 24.18+ within Node 24 and the Windows printer/Office prerequisites.
2. Run `npm ci` inside `app/`, copy `.env.example` to `.env.local`, then enter the correct Supabase/server configuration locally.
3. Apply only missing Supabase migrations in filename order. Verify `select public.kiosk_data_contract_version();` returns `3`.
4. Use normal sign-in and an explicitly provisioned admin account. There is no default password or offline admin access.
5. Configure real shop hours, rates, staff capacity and installed physical printers. Supply verified wallet details before enabling GCash/Maya.
6. Run tests/lint/build, then `npm run start`. Verify customer pages, admin access protection, a representative PDF/Word/Excel file and actual printer output on the shop PC.
7. Back up the persistent runtime folder and database/storage. The local signing key must survive restarts so existing pickup QR tickets remain verifiable.

## Hosting

The customer ordering pages and editors can run on Vercel using shared Supabase storage, quotes and settings, with Google Drive providing cloud Office previews. Physical Windows printers, the staff dashboard and local buffer/recovery features remain on the shop Windows machine. Follow [VERCEL-ORDERING.md](VERCEL-ORDERING.md) for the required migration, shared signing keys, private environment variables and coordinated shop activation. Import the repository with Root Directory `app`, Next.js and Node 24.x. GitHub Pages is static hosting and cannot run these server actions or local hardware integrations.

The default start command listens on loopback port 3100. For a private shop LAN, reserve the Windows server PC's address and set `KIOSK_BIND_HOST=0.0.0.0` in `.env.local`. Set `NEXT_PUBLIC_LAN_IP` to the IP only (for example, `192.168.1.50`), and set `NEXT_PUBLIC_APP_URL` and `KIOSK_APP_URL` to `http://<server-lan-ip>:3100`. Rebuild/restart, allow inbound TCP 3100 only on the Windows Private network profile, and add the app URL to Supabase Auth's allowed redirect URLs. Customers use `/order`; staff use `/login?redirect=/admin`. Environment changes require a rebuild when they affect `NEXT_PUBLIC_*` values. Do not forward the port from the router to the public internet. Public hosting requires HTTPS, a reverse proxy, trusted origins and authentication/storage configuration.

## Automated checks

The `App checks` workflow runs on pushes to `main`, pull requests and manual dispatch. It uses pinned official checkout/setup-node actions, Node 24, Linux/Windows regression checks and a Windows build/audit. Production secrets are unnecessary and must not be added to CI for these checks. Native Office/printer/UPS integration remains a separate local validation.

Before a manual push, run `node scripts/check-repository.mjs` from the repository root after staging the intended files. It checks the exact Git index and reports file paths, never matched secret values. It rejects credential patterns, private/runtime artifacts, customer-document extensions outside an explicit fixture folder and files exceeding GitHub's per-file limit.

## Updates

Pull reviewed commits, install locked dependencies with `npm ci`, apply only new migrations, rebuild and restart during an appropriate operating window. Inspect runtime recovery status before and after a restart. Never delete local SQLite, proofs or print receipts to resolve a sync problem; reconcile the error first.

