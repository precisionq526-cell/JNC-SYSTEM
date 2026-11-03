# Wallet settings and customer email

The current app runs on the shop Windows server. Its wallet settings and email queue persist in the same SQLite recovery database as other local operational state. Include the runtime folder in the existing backup plan. A future separate cloud ordering deployment must share these settings through its cloud configuration; this update does not create that deployment split.

In Admin → Settings, update GCash/Maya account names and numbers, upload a real PNG/JPG/WebP payment QR, and enable the wallets the shop accepts. One number or one QR is required for an enabled wallet. Customer checkout refreshes these details every 30 seconds and when focused. Print/payment receipts remain separate from the shop's payment QR image.

Online orders require a full name, email and contact number. Walk-ins can choose Pay at pickup, GCash or Maya. Pay-at-pickup cash tickets are emailed as soon as the order is confirmed, with payment clearly marked due. Scheduled orders can choose Prepay at counter, GCash or Maya. Scheduled counter requests remain held until staff confirm cash was received, and expire under the saved unpaid-request policy. Wallet receipts and student proofs still require manual review. Email cannot release a ticket while those required checks are pending.

## Gmail setup

The selected sender is `precisionq526@gmail.com`. Enable 2-Step Verification for that account, create an application-specific password, and enter it privately in `app/.env.local`:

```dotenv
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=precisionq526@gmail.com
SMTP_PASS=
```

Fill `SMTP_PASS` locally with the Gmail App Password. Do not use the normal Google account password, paste the credential in chat, or commit the environment file. From the source copy's `app/`, run `npm run email:verify` to check authentication without sending an email, then restart the shop server. The sender/queue panel is removed from Admin Settings; the background email worker starts with the server. [Google's app-password instructions](https://support.google.com/accounts/answer/185833).

Order confirmation, payment approval, and student approval persist the email job and immediately wake the server's sender. SMTP runs in the background, so ordering and print controls stay responsive. This works the same for phones and other PCs using the shop server's LAN address; their browsers do not send the mail. The 30-second scan remains a recovery mechanism for interrupted requests. A signed pickup QR PNG is attached. Payment approval alone does not send an email while student verification is pending. Historical approvals made before feature activation and cancelled/failed/collected requests are excluded. A mail-server acceptance is recorded as sent; internet access and SMTP credentials are required, and the recipient's provider controls inbox arrival time.

Jobs survive restarts and are claimed before sending. Known authentication/connection rejections retry automatically after a delay. A send interrupted after SMTP may have accepted the message is marked for review; inspect the Gmail Sent folder before manually sending another copy. Never clear recovery state to resolve a mail error.

## Verification

After staff inspect the physical output and use **Mark as complete**, the server verifies saved completion, persists a separate finished-order email and immediately wakes the background sender. It includes the order number, pickup QR and whether cash is still due. No customer page needs to stay open. Orders in Printing/finishing do not receive this email. Repeated completion requests cannot duplicate a sent message. A queued ready message is cancelled if the order returns to production before sending. The recovery scan discovers new missed completions; historical completions from before feature activation are excluded.

Both ticket and finished notifications continue using the same durable queue after the email UI is removed. This update uses the existing local runtime database and requires no new Supabase migration. The [order flow review](ORDER-FLOW-REVIEW-2026-10-30.md) describes the walk-in, scheduled and admin process, including payment timing.

The regression suite uses an isolated SQLite fixture, synthetic orders and a mocked SMTP transport. It checks required contacts, wallet persistence and authorization, image validation, withheld tickets, student holds, signed QR decoding, duplicate prevention, restarts, missing sender credentials and uncertain sends. It sends no real emails and creates no live orders.
