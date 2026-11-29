# Order flow review — updated 8 November 2026

The printing flow follows the customer and admin sequence below, with payment timing depending on the selected method. This review covers the customer `/order` pages used from phones and PCs on the shop server's network.

## Customer ordering

Both paths start with upload → preview/check → edit if needed → save edits → confirm print specifications → choose Walk-in or Scheduled. Editing is available for the file types supported by the editor. Edits replace the staged upload; the verified quote and final preview use the edited file. A scheduled order also saves a validated pickup date/time. Contact name, email and phone are required for customer online orders.

| Path | Payment and placement | Notification and pickup |
| --- | --- | --- |
| Walk-in, cash | Choose cash → place order → order enters the queue without prepayment | Order received acknowledgement and ticket → printing → staff mark complete → ready email → cash and handover → Mark as done |
| Walk-in, GCash/Maya | Choose wallet → send payment and attach receipt/reference → submit request → immediate acknowledgement → staff verify funds → release | Ticket after approval → printing → staff mark complete → ready email → handover → Mark as done |
| Scheduled, GCash/Maya | Choose pickup date/time → enter contacts → choose wallet → attach proof → submit request → immediate acknowledgement → staff approve payment | Ticket after approval → printing → staff mark complete → ready email → handover → Mark as done |
| Scheduled, counter prepayment | Choose pickup date/time and cash → submit held request → immediate acknowledgement → pay at counter → staff approve cash | Ticket after prepayment approval → printing → staff mark complete → ready email → handover → Mark as done |

Scheduled counter cash is the sequence distinction: the system records a held request before staff confirm cash. It does not release the production ticket before prepayment. Wallet transfers happen before request submission, with approval afterward. New orders do not offer student discounts or request student ID proof. Previously recorded student holds remain subject to their original checks.

## Admin quick process

1. Open Home. Pending and queued walk-in orders appear under Queued orders; payment/student holds are identified for staff review. View order status opens the production page.
2. Choose Automatic or Manual in Settings. Automatic mode sends released, previously unprinted files to compatible idle printers while queue processing is enabled. A verified admin sign-in initializes a new server automatically. Manual mode restores printer selection and file review on the normal order page: select the exact Windows queue, review the files, then Confirm Print. Previously attempted files are not automatically reprinted. Manual two-sided printing requires staff handling.
3. When submission starts, the order enters Printing / finishing. Windows queue completion leaves it there for physical output inspection.
4. Inspect every file, page, copy and selected finishing task. Click Mark as complete and confirm the inspection. Only persisted database completion moves the order to Ready for pickup.
5. Completion immediately queues a separate finished-order email on the server. The worker retries recoverable email failures and discovers missed new completions after interruptions. SMTP does not run in the customer's browser. A customer tracking page also updates while open.
6. Verify the pickup QR or order identity, receive any outstanding cash and hand over the prints. Click Mark as done on Home, enter cash received when required and confirm handover. Collection moves the order to History. The Orders status editor and pickup scanner also remain available.

The normal order page shows per-file progress and keeps Mark as complete available after submission. Manual mode includes printer selection and recovery there. Staff-assisted printing & recovery remains available for manual duplex and reviewed reprints in Automatic mode. The printing mode survives restarts. Settings also lets staff adjust opening/closing hours and working days in Asia/Manila.

## Gap fixed in this update

Previously completion only updated the tracking page and could display a browser notification if the customer's page remained open and notifications were allowed. It did not send a finished-order email. A separate durable ready-email job now runs after staff-confirmed completion, with its own duplicate guard and message ID. An email failure does not undo completion. A queued finished message is withheld if the order is reopened before sending. Old completed history is excluded from recovery discovery.

New orders receive an acknowledgement before payment approval, without a pickup QR or premature ticket release. Cloud submission schedules delivery after the server response, so a pending-payment page does not need to stay open. Notifications use email and the live tracking page. SMS sending is not implemented. Valid SMTP settings and internet access are needed; provider acceptance does not guarantee an exact inbox-arrival time. Kiosk orders receive acknowledgement/ready emails only when they include a valid email address.

History CSV exports include only approved transaction and timing fields. The public order number is the sole Order ID. Customer names, email addresses, phone numbers, free-text notes, filenames, raw options and internal UUIDs are excluded. Ready orders remain active until collection or recorded disposal; imported history and the 101 worksheet observations remain available.

## Verification

The regression tests use synthetic customer orders, isolated SQLite/PostgreSQL fixtures and a mocked mail sender and print engine. They verify payment release rules, immediate ticket and finished-email enqueue, duplicate protection and restart recovery, no finished email in active stages, staff completion persistence, automatic printer selection, and completed-page behavior. No real customer orders, emails or physical print jobs are created by these tests.

Apply **20261108090000_order_lifecycle_alignment.sql** after the cloud-ordering migration for shared acknowledgement jobs and History pagination. It is included in the portable package's cumulative UPDATE DATABASE.sql. The migration retains existing order/payment/file data and does not email historical customers. The shop's physical printers and destination PC must still be checked there with the setup checker and an end-to-end order.

Standard pricing: the shop policy/per-page pricing editor is removed. The existing stored rates and finishing fees remain in use. All new quotes have zero student discount, including requests from old browsers. Old discounted draft quotes must be refreshed. Existing placed orders keep their recorded totals.
