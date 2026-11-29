# JNC System

Printing orders, payment verification, queue management and counter collection for JandC Internet Cafe and Services.

The customer interface supports file uploads, source-preserving document editing, print previews, itemized page pricing, scheduled pickup and order tracking. The staff dashboard provides payment and student verification, production stages, signed pickup tickets, collection, reports and recovery tools. Live operational actions use saved database records. History also shows 101 sample observations dated October 28–29, 2026. These display records have their own source marker and do not create transactions, printer jobs or payment entries.

## Requirements

- Node.js **24.18 or newer within Node 24** and npm. Node's built-in SQLite stores the local recovery buffer.
- A Supabase project with Auth, PostgreSQL and private Storage.
- Windows for physical printer discovery, Windows print queues, local Office conversion and printer recovery. Install the required printer drivers and a compatible local Microsoft Office/conversion engine.
- This repository includes the portable SumatraPDF print engine and its license. See [third-party notices](app/THIRD_PARTY_NOTICES.md).

GitHub hosts the source and automated checks. Running the complete app requires a persistent Windows/Node server with its local storage and printers; GitHub Pages cannot run that backend.

The customer ordering pages can also run separately on Vercel, using shared Supabase quotes, private direct uploads, Google Office conversion and shared pickup tickets. The Windows shop installation continues to process and print requests. Follow the [Vercel ordering setup](docs/VERCEL-ORDERING.md) before deploying; the shared database migration, shop signing key and Google authorization must be configured first.

## Local setup

```powershell
git clone https://github.com/precisionq526-cell/JNC-SYSTEM.git
cd JNC-SYSTEM/app
npm ci
Copy-Item .env.example .env.local
```

Fill in `.env.local` on the shop server. Keep the service-role key, device token and any administrative credentials out of Git. The example contains placeholders only.

For a **new Supabase project**, apply the files in `app/supabase/migrations/` in filename order using the project's SQL Editor. Supabase migrations require the Supabase-provided Auth/Storage schemas. The staff print update `20261029130000_printing_lane_output_confirmation.sql` (workflow version 6) moves submission into the Printing lane before the engine starts, and Windows queue completion stays pending physical output approval. Staff use Mark as complete after checking the sheets. The cloud-ordering migration adds private uploads, shared quotes/settings and the cloud ticket email queue. The latest migration, `20261108090000_order_lifecycle_alignment.sql`, adds immediate placement acknowledgements and keeps ready-for-pickup orders active until collection. Follow the [Vercel ordering setup](docs/VERCEL-ORDERING.md) before activating shared mode. An existing installation should apply only unapplied migrations. The [Windows-ready setup](docs/WINDOWS-READY-SETUP.md) explains the package that includes Node and the compiled app for a new or low-memory shop PC. Configure Auth URLs for the actual app address and create/promote an administrator through the project's approved account process; there is no default admin password.

```powershell
npm run build
npm run start
```

Open [customer ordering](http://127.0.0.1:3100/order) or [staff sign-in](http://127.0.0.1:3100/login?redirect=/admin). For everyday use, double-click **Run Dashboard.bat**, or run `npm run local` from `app/`. This builds the optimized app after source/configuration changes and reuses that build on later launches, so opening a page does not compile it. The launcher runs in the background and saves logs in `output/`. Use `npm run dev` only while changing code. Commands run from `app/`.

The Windows launcher resolves the app relative to its own folder, including paths with spaces and Unicode characters. Extract the entire project into a writable local folder on the destination PC, install the required Node version, run `npm ci`, and configure `.env.local`. Startup checks give specific instructions for missing prerequisites. A first build can take several minutes; the launcher shows progress and waits up to 15 minutes. Moving the project to another folder forces a new build. Reopening the launcher reuses its matching running instance; an earlier server with different code/settings must be stopped before the updated copy can use the same port. Closing a browser tab does not stop the server.

## Configuration and operation

- Print files, private proofs, SQLite state and print receipts live outside Git. Back up the persistent runtime folder, including its signed-ticket key, together with the database/storage configuration.
- Staff capacity is independent of physical printer count. Print jobs can run in parallel across ready printer queues installed on the server; the staff setting controls service estimates and can pause dispatch. In **Admin → Settings**, select **Automatic** or **Manual** printing and edit the shop opening time, closing time and working days (Asia/Manila). Automatic mode assigns released files to compatible available printers; Manual mode waits for staff to choose a printer, review each file and click Confirm Print on the order page. The mode survives server restarts, and jobs already being submitted continue when it changes. Saved shop hours update customer pickup choices and order-intake rules. Existing pricing and other shop policies remain in use.
- Configure wallet names, numbers and/or payment QR images in **Admin → Settings → Online payment accounts**. Settings persist in the shop server's recovery database and refresh on its customer checkout pages. The requested initial GCash account is included with its supplied masked name; replace that name with the verified full name. Maya stays disabled until configured. Environment wallet values remain a fallback before the first settings save. Online checkout requires name, email and phone. Walk-ins offer Pay at pickup alongside GCash/Maya; scheduled orders offer Prepay at counter alongside GCash/Maya. Scheduled counter prepayment and all applicable wallet/student checks must pass before ticket release.
- New orders with a valid email immediately queue an **Order received** acknowledgement, including payment-held requests. It contains no pickup QR. Released online tickets receive a separate signed pickup QR after the required approvals; **Mark as complete** sends the ready notice. The server sends mail for phones and other connected PCs. Configure private `SMTP_USER`/`SMTP_PASS` values on the shop server (Gmail requires an App Password with 2-Step Verification). Pending and failed deliveries survive restarts. Ambiguous SMTP sends require staff review; historical customers are not mailed retroactively. See [ticket email setup](docs/TICKET-EMAIL.md).
- In Manual mode, **Confirm Print** submits the selected files to the chosen Windows printer. Staff inspect the output and click **Mark as complete**, which moves the order to **Ready for pickup**. After payment and handover, **Mark as done** on Home records collection and moves it to History. History CSVs use the public order number as their sole **Order ID** and omit personal details, notes, filenames, raw configuration and internal IDs.
- Submitted wallet receipts stay pending until reviewed. Only expired unpaid counter requests without a receipt are eligible for automatic cancellation.
- Reconnection automatically synchronizes accepted buffered files and proofs to the configured Supabase project. Normal admin sign-in remains required; uncertain physical print outcomes require staff inspection.
- The default server binds to `127.0.0.1`. For shop LAN access, reserve the Windows server PC's LAN address, set `KIOSK_BIND_HOST=0.0.0.0`, set `NEXT_PUBLIC_LAN_IP` to the IP only (for example, `192.168.1.50`), and set `NEXT_PUBLIC_APP_URL` and `KIOSK_APP_URL` to `http://<server-lan-ip>:3100`. Rebuild/restart after changing `.env.local`, allow inbound TCP 3100 on the Windows Private network profile, and add the same app URL to Supabase Auth's allowed redirect URLs. Admin pages still require normal admin sign-in. Keep the network private; public hosting requires HTTPS, a reverse proxy, trusted origins and authentication/storage configuration. Never put the service-role key in a `NEXT_PUBLIC_*` variable.

See [launch instructions](docs/GITHUB-LAUNCH.md) and the [SOP implementation record](docs/SOP-IMPLEMENTATION.md). The earlier numbered design documents record the initial architecture; the implementation record and current source describe the latest workflow.

## Validation

```powershell
cd app
npm test
npm run lint
npm run build
npm audit
```

The automated tests create synthetic local fixtures and mock printer/payment actions. Native Office, real printer jams, camera hardware and UPS/power-loss behavior require separate shop-PC checks. Live read-only smoke checks are available through `node scripts/sop-live-smoke.integration.mjs` after configuring the environment and starting the app. Do not run account-maintenance or migration utilities against production without reviewing their purpose.

GitHub Actions runs tests/lint on Linux and Windows, plus a Windows production build, without production credentials. No live order, payment approval or physical print is required by CI.

## Repository layout

| Folder | Contents |
| --- | --- |
| `app/src` | Next.js UI, server actions, printing, queue and recovery logic |
| `app/supabase/migrations` | Ordered database migrations |
| `app/scripts` | Tests, local hardware bridges and reviewed maintenance utilities |
| `app/vendor` | Portable print runtime and third-party license texts |
| `docs` | Setup, architecture and verification records |

Customer files, credentials, runtime databases, generated builds and local test output are excluded by `.gitignore`. See [security reporting](SECURITY.md) and [third-party notices](app/THIRD_PARTY_NOTICES.md). No new open-source license is assigned to the application code by this repository setup.

