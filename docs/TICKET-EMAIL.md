# Wallet settings and customer email

The shop Windows server persists local wallet settings and email jobs in its SQLite recovery database. Include the runtime folder in the existing backup plan. Installations with public cloud ordering use the shared Supabase email queue; follow [Vercel ordering setup](VERCEL-ORDERING.md) and apply **20261108090000_order_lifecycle_alignment.sql** to enable all three notification kinds there.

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

Successful order placement queues an **Order received** acknowledgement and immediately wakes the sender, including wallet, scheduled-counter and student-held requests. It has no pickup QR and does not approve payment or release the ticket. A valid email is required; kiosk orders without an email cannot receive notifications. Orders created before acknowledgement activation are excluded.

Ticket release, payment approval and student approval retain their existing notification rules. The separate ticket email attaches the signed pickup QR only after all required checks pass. Cash-at-pickup online orders can receive both acknowledgement and ticket at placement. SMTP runs in the background, so ordering and print controls stay responsive. This works the same for phones and other PCs using the shop server's LAN address; their browsers do not send the mail. The 30-second scan recovers missed local jobs. A mail-server acceptance is recorded as sent; internet access and SMTP credentials are required, and the recipient's provider controls inbox arrival time.

Jobs survive restarts and are claimed before sending. Known authentication/connection rejections retry automatically after a delay. A send interrupted after SMTP may have accepted the message is marked for review; inspect the Gmail Sent folder before manually sending another copy. Never clear recovery state to resolve a mail error.

## Verification

After staff inspect the physical output and use **Mark as complete**, the server verifies saved completion, persists a separate finished-order email and immediately wakes the background sender. It includes the order number, pickup QR and whether cash is still due. No customer page needs to stay open. Orders in Printing/finishing do not receive this email. Repeated completion requests cannot duplicate a sent message. A queued ready message is cancelled if the order returns to production before sending. The recovery scan discovers new missed completions; historical completions from before feature activation are excluded.

Acknowledgement, ticket and finished notifications use the same durable queue after the email UI is removed. Local-only email uses the existing runtime database. Shared/cloud email requires the included lifecycle-alignment migration. After ready output is handed over, staff use **Mark as done** on Home to record payment and collection; the order then enters History.

The regression suite uses an isolated SQLite fixture, synthetic orders and a mocked SMTP transport. It checks required contacts, wallet persistence and authorization, image validation, withheld tickets, student holds, signed QR decoding, duplicate prevention, restarts, missing sender credentials and uncertain sends. It sends no real emails and creates no live orders.
