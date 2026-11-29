# Customer ordering on Vercel

The public deployment runs the existing ordering pages and editors. The shop PC still runs the staff dashboard, file sync, physical printers and print recovery. Both use the same Supabase project. Pricing rates and calculations are unchanged.

## Prepare the database and shop PC

1. Back up the shop runtime folder and database. Apply the existing migrations, followed by **app/supabase/migrations/20261103090000_cloud_ordering.sql** and **20261108090000_order_lifecycle_alignment.sql**. These add private upload/derived buckets, shared quotes/settings, a durable email queue and immediate placement acknowledgements. They do not activate shared emails by themselves. Update both deployments together so each worker understands the received, ticket and ready email kinds.
2. Save the payment accounts in Admin > Settings so they exist in the shop runtime database.
3. Stop the shop server. From **app/**, run **node scripts/prepare-cloud-ordering.mjs**. It writes the ignored **.env.cloud.local** file and preserves the existing QR signing key. It does not print secrets or change remote settings.
4. Copy the generated shared variables into the shop **.env.local**. Keep **KIOSK_DEPLOYMENT=local** on this PC. Do not set **VERCEL=1** locally.
5. Run **node scripts/prepare-cloud-ordering.mjs --publish** to copy the wallet configuration and legacy email delivery states into Supabase, then activate the shared email queue. Sent emails remain sent; uncertain local sends require review instead of being resent. Restart the updated shop server. Keep it on **KIOSK_SHARED_ORDERS=1** whenever the public site is active.

Never rotate the shared ticket key as part of deployment. Vercel and the shop must use the same value. The updated shop verifier also accepts earlier local tickets. Local-only installations continue using their existing SQLite quotes, settings, email outbox and Windows conversion. With shared mode enabled, the shop still saves its own quotes locally and falls back to its verified payment settings during a connection outage; offline requests use the existing recovery buffer.

## Authorize Google conversion

1. In the shop's Google Cloud project, enable the Google Drive API.
2. Configure the OAuth consent screen and a Web application OAuth client. Add the redirect URI **http://127.0.0.1:53682/callback**.
3. Privately set **GOOGLE_CONVERSION_CLIENT_ID** and **GOOGLE_CONVERSION_CLIENT_SECRET** in the shop **.env.local**.
4. Run **node scripts/authorize-google-conversion.mjs** from **app/**. Open the displayed authorization URL and consent using the shop account. Customers do not need Google accounts.
5. The helper saves the refresh token to the ignored **.env.google-conversion.local**. Copy its setting into Vercel's private environment along with the client ID/secret. Do not commit or share the token files. Follow Google's production OAuth configuration and verification requirements; testing-mode authorizations can expire.

The scope is **drive.file**: conversion uses files created by this integration. Each Office source is retained in its original format for the current browser editor. Google receives a temporary copy, exports a PDF, and the copy is deleted. The maintenance job removes copies left by interrupted requests.

Google's standard PDF export supports output up to 10 MB and applies its own import quotas/format limits. DOCX, XLSX and PPTX layout, fonts and formulas must be checked with representative shop documents before launch. Unsupported or oversized conversions show an error and keep the source; they are not silently replaced by a different renderer. Uploading an already exported PDF remains available.

### Google production branding

Publishing the external OAuth app requires public branding URLs. Deploy the website first, while the existing tester authorization is available for setup. Review the Privacy Policy at **/privacy** against the shop's actual data practices before publishing it.

In Google Auth Platform > Branding, use the real HTTPS homepage at **/order**, the Privacy Policy at **/privacy** on the same domain, the app name **JNC System**, and the shop support email. Add the site's domain to Authorized domains and complete Google's ownership/brand checks. Do not use localhost or a made-up URL for these public fields.

If Search Console asks for an HTML-tag ownership check, set **GOOGLE_SITE_VERIFICATION** in Vercel to the token from Google's meta tag, redeploy, then verify. The app renders that verification metadata without adding the token to source code.

Return to Audience and publish the OAuth app after its required branding is complete. Testing-mode refresh tokens for Drive access expire after seven days; authorize again after moving to production and update the private refresh-token setting. Publishing does not remove Google's other token-revocation or expiration conditions.

## Configure Vercel

Import the repository with **Root Directory: app**, framework **Next.js**, Node **24.x** and build command **npm run build**. The application detects **VERCEL=1** and switches the customer flow to direct uploads and shared storage. Staff/hardware routes stay on the shop installation.

Set these environment variables privately:

- **NEXT_PUBLIC_SUPABASE_URL**, **NEXT_PUBLIC_SUPABASE_ANON_KEY**, **SUPABASE_SERVICE_ROLE_KEY**: the same project as the shop.
- **NEXT_PUBLIC_APP_URL**, **KIOSK_APP_URL**: the production HTTPS site URL.
- The generated **KIOSK_TICKET_SIGNING_KEY**, **KIOSK_UPLOAD_SIGNING_KEY**, **CRON_SECRET**, and **KIOSK_SHARED_ORDERS=1**.
- **GOOGLE_CONVERSION_CLIENT_ID**, **GOOGLE_CONVERSION_CLIENT_SECRET**, **GOOGLE_CONVERSION_REFRESH_TOKEN**.
- **SMTP_HOST**, **SMTP_PORT**, **SMTP_USER**, **SMTP_PASS**: the existing ticket email sender.

Add the HTTPS site URL to the Supabase Auth URL/redirect configuration. Supabase Storage must permit the site's browser origin and its bucket/project upload limits must cover the intended file sizes. The app retains its 200 MB combined order limit; an account/storage plan can impose a lower limit. No file is made public.

**app/vercel.json** includes a daily recovery/cleanup cron. Vercel supplies the private **CRON_SECRET** in its Authorization header. For faster unattended email recovery, configure a permitted external scheduler to call **GET /api/cron/orders** with **Authorization: Bearer <CRON_SECRET>** every few minutes, or use a Vercel plan/schedule supporting that interval. The default daily cron is compatible with limited cron plans; it is not a promise of minute-by-minute recovery.

## End-to-end behavior

- Browser files upload directly to a private Supabase staging bucket using scoped upload tokens. The application checks the browser session, signed manifest, byte size and checksum before processing any file.
- Server previews and PDF editor outputs return short-lived private download links, avoiding large function responses. Photo and Office source editing remain in the existing UI.
- Editing invalidates the preview/quote through the current file fingerprint. Rates, copies, color analysis and finishing calculations are unchanged.
- A quote created by the public cloud site stores a verified print-ready PDF. Its checksum, original-source hash and layout fingerprint travel with the order. The shop sync retains a verified local copy of that PDF and prints the same bytes that were priced. Failure to retrieve/verify a quoted PDF stops printing.
- Cash pickup tickets and payment-held requests keep their existing release rules. A shared signing key makes online QR tickets valid at the counter.
- A database trigger queues an Order received acknowledgement immediately after successful placement, including payment-held requests. It contains no pickup QR. Ticket emails retain their payment/student approval rules; the ready email follows staff output confirmation. Both the cloud endpoint and shop worker claim jobs atomically. Ticket display wakes its delivery endpoint without waiting for SMTP. Sent jobs are not resent; interrupted/ambiguous sends require staff review. The activation timestamp prevents acknowledgements being sent to historical customers.
- Unpaid requests remain held while the shop is offline. Printing, finishing and approval resume when staff reconnect.

Shared email delivery state is stored in **cloud_ticket_emails**. For a **review** job, check the sender's Sent folder before any manual retry. Legacy local email summaries describe the previous local outbox; the shared dashboard reads the cloud queue when shared mode is active.

## Validate before launch

Run **npm test**, **npm run lint**, **npx tsc --noEmit** and **npm run build** from **app/**. Also build with **KIOSK_DEPLOYMENT=cloud** using a separate build directory.

With the real configuration, check PDF/image uploads larger than 4.5 MB, DOCX/XLSX/PPTX previews, edits followed by refreshed quotes, cash and wallet submission, approval, ticket QR scanning, placement/ready email deduplication, and verifying that the synchronized quoted PDF remains available locally after a connection loss. Physical dispatch still requires the existing staff authorization and database print claims. The automated suite uses synthetic files and mocked Google/SMTP services; it does not authorize Google or send real orders to a printer.

Official references: [Google import](https://developers.google.com/workspace/drive/api/guides/manage-uploads), [Google export limits](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export), [OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server), [signed uploads](https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl), [Vercel request limits](https://vercel.com/docs/functions/limitations).
