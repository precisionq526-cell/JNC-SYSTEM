# Order flow review — 30 October 2026

The printing flow follows the customer and admin sequence below, with payment timing depending on the selected method. This review covers the customer `/order` pages used from phones and PCs on the shop server's network.

## Customer ordering

Both paths start with upload → preview/check → edit if needed → save edits → confirm print specifications → choose Walk-in or Scheduled. Editing is available for the file types supported by the editor. Edits replace the staged upload; the verified quote and final preview use the edited file. A scheduled order also saves a validated pickup date/time. Contact name, email and phone are required for customer online orders.

| Path | Payment and placement | Notification and pickup |
| --- | --- | --- |
| Walk-in, cash | Choose cash → place order → order enters the queue without prepayment | Ticket/placement email → automatic printing when a compatible printer is idle → staff mark complete → finished email → cash received at counter → verified pickup |
| Walk-in, GCash/Maya | Choose wallet → send payment and attach receipt/reference → submit request → staff verify receipt and funds → release the order | Ticket/placement email after approval → automatic printing → staff mark complete → finished email → verified pickup |
| Scheduled, GCash/Maya | Choose pickup date/time → enter contacts → choose wallet → send payment and attach proof → submit request → staff approve payment → release | Ticket email → production → staff mark complete → finished email → pickup |
| Scheduled, counter prepayment | Choose pickup date/time and cash → submit a held counter-prepayment request → pay at counter → staff approve receipt of cash → release | Ticket email only after prepayment approval → production → staff mark complete → finished email → pickup |

Scheduled counter cash is the sequence distinction: the system records a held request before staff confirm cash. It does not release the production ticket before prepayment. Wallet transfers happen before request submission, with approval afterward. New orders do not offer student discounts or request student ID proof. Previously recorded student holds remain subject to their original checks.

## Admin quick process

1. Open Home. Pending and queued walk-in orders appear under Queued orders; payment/student holds are identified for staff review. View order status opens the automatic status page without a printer picker or Confirm Print step.
2. Automatic printing stays enabled; leave queue processing enabled. A verified admin sign-in initializes a new server automatically. Released unprinted files go to compatible idle printers. Previously attempted files are not automatically reprinted. Manual two-sided printing requires staff handling.
3. When submission starts, the order enters Printing / finishing. Windows queue completion leaves it there for physical output inspection.
4. Inspect every file, page, copy and selected finishing task. Click Mark as complete and confirm the inspection. Only persisted database completion moves the order to Complete Orders.
5. Completion immediately queues a separate finished-order email on the server. The worker retries recoverable email failures and discovers missed new completions after interruptions. SMTP does not run in the customer's browser. A customer tracking page also updates while open.
6. Verify the pickup QR or order identity. Receive any outstanding cash before marking Collected. Completed-order links open the completed summary rather than Confirm Print.

The normal order page shows assigned printers and per-file progress, updates every five seconds, and keeps Mark as complete available after submission. Manual printer selection, manual duplex steps and reviewed reprint/recovery controls are on the separate Staff-assisted printing & recovery page. There is no automatic-printing enable/pause control. A new server initializes automatically on verified admin sign-in.

## Gap fixed in this update

Previously completion only updated the tracking page and could display a browser notification if the customer's page remained open and notifications were allowed. It did not send a finished-order email. A separate durable ready-email job now runs after staff-confirmed completion, with its own duplicate guard and message ID. An email failure does not undo completion. A queued finished message is withheld if the order is reopened before sending. Old completed history is excluded from recovery discovery.

Notification delivery here means email to the supplied customer address, plus the live tracking page. SMS sending is not implemented. Valid SMTP settings and an internet connection are needed for email; provider acceptance does not guarantee an exact inbox-arrival time. Legacy kiosk-only orders have optional contact details and are outside this email path.

## Verification

The regression tests use synthetic customer orders, isolated SQLite/PostgreSQL fixtures and a mocked mail sender and print engine. They verify payment release rules, immediate ticket and finished-email enqueue, duplicate protection and restart recovery, no finished email in active stages, staff completion persistence, automatic printer selection, and completed-page behavior. No real customer orders, emails or physical print jobs are created by these tests.

No new database migration is needed for this notification change on an installation already using print-workflow version 6. The shop's physical printers and destination PC must still be checked there with the setup checker and a real end-to-end order.

Standard pricing: the shop policy/per-page pricing editor is removed. The existing stored rates and finishing fees remain in use. All new quotes have zero student discount, including requests from old browsers. Old discounted draft quotes must be refreshed. Existing placed orders keep their recorded totals.
