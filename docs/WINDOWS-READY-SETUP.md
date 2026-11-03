# JNC Windows-ready setup — 30 October 2026

This package includes the built app, Windows x64 Node runtime, and PDF print engine. The destination Windows 10/11 PC does not need Node installation, npm, a source build, ChatGPT, or Antigravity. It is built for this shop's existing Supabase public configuration.

1. Extract the entire JNC-System folder to a writable local folder. Do not run from inside the ZIP.
2. Copy the working installation's app/.env.local settings file securely to the new PC. Double-click **Setup Dashboard.bat**, select that file, and choose whether other local devices will connect. Setup replaces the old PC's storage and print-engine paths with paths on this PC. Private passwords and keys are excluded from this ZIP.
3. Open your existing Supabase project's SQL Editor, paste this package's **UPDATE DATABASE.sql**, and run it once. It requires the existing verified print workflow and upgrades it to version 6. Version 6 shows printing as soon as submission starts and prevents the Windows spooler from prematurely moving an order to Complete Orders. Earlier selected-order printing and stale-printer-slot fixes are also included. It retains existing orders and is repeatable. The app cannot apply database-administrator SQL using its normal service key.
4. Double-click **Run Dashboard.bat**. It starts the included build and opens staff sign-in. Use **Stop Dashboard.bat** before replacing or moving the folder.
5. If phones/other PCs will connect, use the server address shown by setup and run **Allow Local Network.bat** once on the server. This allows TCP 3100 only on the Windows Private profile for the local subnet. Only this server runs the app; other devices use a browser.

After replacing an older app build, refresh open dashboard and customer tabs on every device before testing. Keep the same persistent runtime data when updating an active server.

## Printing

After staff click **Mark as complete**, customer online orders receive a separate finished-order email, in addition to their ticket email. SMTP settings remain in app/.env.local. The email queue is durable; browser tabs do not need to stay open. Preserve the runtime folder when updating. See ORDER-FLOW-REVIEW-2026-10-30.md in the source copy for the audited customer/admin sequence. This change needs no new SQL beyond workflow version 6.

**Automatic printing:** It stays enabled without an on/off switch. On a new PC, signing in to the admin dashboard automatically binds the worker to the verified administrator. That binding is reused after restarts. Released orders with no previous print attempt are sent to compatible idle printers in the background, including while other devices are placing orders and staff browsers are closed. Queue processing must be enabled. The worker checks every five seconds and limits preparation to two files at once for low-memory PCs. Payment/student holds apply. Busy printers wait; manual two-sided jobs, failed or uncertain previous attempts require staff handling. The verified worker binding is saved in this PC's runtime database and tied to its computer name. Sign in to the dashboard on a different PC to initialize its binding automatically. Staff still inspect the output and click **Mark as complete**. No new Supabase SQL is needed beyond version 6.

**One PC can scan but cannot print:** Choose **Printing not working on this PC? Check setup** in the printer panel or order page, then **Check printing setup**. This checks the actual print server, Windows account, installed queue, spooler, engine and writable runtime folder without sending a print. Download the report if help is needed. Printer discovery and submission now both fall back through native Windows printers, CIM and installed .NET queues; missing PrintManagement/WMI alone no longer hides a working installed queue from the sender. The engine process handle is retained to handle fast exits on Windows PowerShell 5.1.

The printer list now stays available when switching admin pages. One shared browser list refreshes in the background, and the server shares native status scans across all admin PCs. Paper sizes, color and duplex capabilities load separately and are reused for ten minutes instead of querying every driver on each page visit. Newly installed printers appear on the next refresh; **Refresh now** requests a fresh status scan immediately. The original scan timestamp remains visible, and a failed refresh shows an error while retaining the last detected list. Sending a new print always requires a successful live status scan; it never trusts cached readiness alone. The server warms its discovery cache in the background on startup. This speed update requires no additional SQL after workflow version 6.

Install the real printer's Windows driver/queue on the server PC. Network printers must be reachable from this PC. The normal order page shows automatic assignment and progress without a printer dropdown or Confirm Print controls. The worker chooses compatible idle queues automatically. Staff-assisted printing & recovery is a separate page for manual duplex or reviewed reprints. Every new submission refreshes the Windows scan. Known native offline, paused, jammed or paper-error queues must be fixed before use. Unknown or conflicting driver readings remain selectable for a staff-assisted attempted print, and low paper/toner warnings do not block staff-assisted submission. “Windows queue idle” describes the driver queue; physical readiness still depends on the device, connection and loaded paper. Old unresolved jobs on renamed, disconnected or other-PC queues no longer consume a global printer slot. Windows queues schedule multiple jobs themselves; duplicate file submissions remain blocked.

Run **Fix Printer Setup.bat** if the print spooler is stopped. Windows will ask for Administrator permission. This starts the spooler and configures optional completion logging without deleting queued jobs. Missing completion-log permission no longer prevents submission.

The bundled queue helpers use a process-only execution policy, so Windows' default script policy does not block them. Queue reading and recovery fall back to Windows CIM when PrintManagement is unavailable. Printer scans also tolerate unavailable WMI telemetry. Fix Printer Setup grants monitoring access to the dashboard account even if a different administrator approves the UAC prompt. Run it on the server, not on each customer device. Domain-enforced script restrictions still require the PC administrator's configuration.

Monitoring only inspects queues installed on this server. New print evidence identifies the originating server, so a second test PC sharing the database cannot replace its readings with that PC's empty queue. Use one shop server and open its LAN address in browsers on the other admin/customer devices.

Staff can choose any released order and any of its files to print. Suggested queue priority remains available for planning. Payment/student holds, the shop pause, installed-printer checks and duplicate prevention remain enforced.

Orders move from Queued orders to Printing / finishing before the PDF engine starts. Windows queue completion remains a driver record; it does not prove all paper has physically finished. The order stays in Printing / finishing for the output check. After inspecting every ordered page, copy and finishing task, click **Mark as complete** in the Printing lane, check the confirmation, then **Confirm complete order**. The server verifies the saved completed state before reporting success, and open dashboard tabs refresh.

Complete Orders contains already-confirmed output and displays a **Marked complete** badge. Its links open the dedicated completed-order page with a timestamp, saved files, print history and collection link. Print-confirmation/recovery controls are hidden. If an older release marked a still-unfinished order complete, open **Still printing or output unfinished?**, confirm the physical output is unfinished, then **Return to Printing lane**. This records a correction without resending the file, changing payments, or discarding the original evidence. Collected/disposed orders cannot be reopened.

If Windows cannot report a queue job but the PDF engine successfully submitted it, the order remains in production for staff confirmation. An empty queue, timer, or process exit alone never marks physical printing complete. A failed/uncertain submission is never automatically resent; inspect the queue and output first.

## Confirmation email

Cash orders with payment due at pickup start their ticket email immediately after order confirmation. GCash, Maya and scheduled counter prepayments start it after staff approval and any required review on older orders. Sending is performed by the server for every connected device. Copy the complete working app/.env.local so the SMTP settings are present. The email Settings panel is removed; automatic sending and safe retries continue in the background. Internet access is required. The app starts delivery promptly, while Gmail and the recipient's provider determine actual inbox arrival time.

## Moving existing shop data

The existing Supabase project retains orders, payments and uploaded files. If moving an active server, securely transfer its persistent local files/runtime folder too, including buffered records, print receipts and pickup signing keys. Setup uses %LOCALAPPDATA%/JNC-System/files on a new PC. Preserve the old installation until that transfer is verified.

## On the AMD A4 / 5 GB RAM PC

Use this Windows-ready package. The source ZIP is for development and needs dependencies and a build; compiling is the expensive setup operation this package avoids. The app starts the optimized production server, loads editors only when needed, and reuses the supplied build after moving folders. Large Office documents still depend on the local converter/Office setup and can take longer on that CPU. Actual printer drivers and physical output must be tested on the shop PC.

Logs are in output/dashboard-server.log and output/dashboard-server-error.log. A missing settings file opens setup; a missing bundled file is reported as an incomplete extraction. An unrelated app occupying port 3100 is reported rather than terminated.

Standard pricing: the shop policy/per-page pricing editor is removed. The existing stored rates and finishing fees remain in use. All new quotes have zero student discount, including requests from old browsers. Old discounted draft quotes must be refreshed. Existing placed orders keep their recorded totals.

History: the page shows the live walk-in Queue summary above the recorded orders, with waiting, service and total-time cards. Refresh now updates both the summary and history. Import JSON and Export JSON have been removed; Export CSV, search, corrections and archival remain available.

Scheduled queue: the Queue summary shows estimated mean waiting time, mean service time and mean total time using Scheduled records. The same refresh updates these cards and the order columns. Values reflect the live queue rather than the sample numbers in the design.
