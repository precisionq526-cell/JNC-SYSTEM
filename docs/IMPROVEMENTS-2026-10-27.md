# J&C system improvements — 27 October 2026

**28 October follow-up:** Completion logging is now optional for submission. An engine submission receipt keeps the order in production, and staff can use Print is done after inspecting output when Windows cannot confirm completion. The new version 3 SQL update is included in the [Windows-ready setup](WINDOWS-READY-SETUP.md). Physical printer testing is still required on the destination PC.

The working tree already contained changes before this request. Those changes were retained, including the required customer contact fields, Queue submenus, payment verification, wallet settings and email notifications.

## Implemented changes

| Area | Result |
| --- | --- |
| Customer printing | Back-to-Back controls are hidden, new defaults remain single-sided, and new database submissions reject an old two-sided selection. Historical duplex print data and the existing manual-side engine remain available for reviewed recovery. |
| Image positioning | Millimetre offsets, four 1 mm movement controls, centering and pointer dragging. The renderer limits the image to the page's printable inset and preserves its aspect ratio. These controls position uploaded image files on paper; the existing document editors continue to handle images embedded inside Office/PDF documents. |
| Paper borders | Enable/disable, solid/dashed/dotted, thickness, color and an adjustable inset of 6–40 mm. Portrait/landscape selection is saved with the layout. |
| Preview consistency | Layout is stored in `service_options['Page layout']`. Customer previews, admin saved print PDFs, pricing analysis and print submissions use `prepareFilePdf`. Eye/View links go directly to the saved preview section. |
| Mobile preview | Fluid paper canvases, wrapping controls, constrained grid columns and pointer events. The PDF geometry is independent of viewport dimensions. |
| Confirm Print | Installed printer, known hardware errors, payment/student holds and the print engine are checked. Completion-log access is optional. Matching queue evidence or an engine submission receipt starts production. Missing driver paper telemetry uses the standard Windows size with a warning. |
| Print monitoring | Request-specific document names and Windows job IDs link output to the order/file. Windows completed-job status or a matching PrintService event 307 can confirm completion. A process exit, elapsed timer or empty queue cannot do so. |
| Completion | Windows evidence still completes verified output automatically. Print is done lets an administrator explicitly verify all output and finishing if monitoring is unavailable; the audit distinguishes this from Windows evidence and preserves every original print-run state. |
| Failures and recovery | Unknown, failed and cancelled outcomes remain recoverable. Receipts survive retries, and active Windows jobs block duplicate reprints. The existing remaining-side re-route procedure now registers and monitors its replacement run. Older receipts can be explicitly adopted for recovery as **unverified** records. |
| Queue navigation | Walk-in and Scheduled submenus are preserved. The redundant combined Queue page redirects to Walk-ins. |
| Queue isolation | Walk-in and Scheduled active records, arrivals and completed timing samples are filtered at the database before sample limits. Scheduled statistics cannot consume the Walk-in sample budget. Scheduled Queue has no Queue Summary. |
| Search and algorithms | Exact/partial Order ID search; Order ID, FIFO, LIFO, earliest/latest due date, shortest/longest processing time, CPM and the existing default formula. Algorithm selections persist per lane and govern actual dispatch, with deterministic ties. |
| Default formula | The request calls it ATP-C; the repository implements **ATC-P**. The existing formula and dispatch policy are preserved, and the UI identifies this naming difference. |
| CPM | Calculates dependency-path duration from real saved workflow tasks. It rejects cycles, missing dependencies and invalid durations. The option stays unavailable when those task definitions do not exist; independent jobs receive no invented dependencies. |
| History | Completed orders now appear alongside collected/cancelled/failed records. Server pagination, Order ID search, CSV/JSON export, validated JSON import, limited customer/notes corrections and confirmed archival are implemented. Imports are transactional, reject duplicate IDs/numbers and do not create live print jobs. Production/payment fields remain protected and modifications are audited. |
| Performance | Bounded history pages, lane-filtered timing queries, query indexes, a short shared Windows scan cache and reused document rendering. Existing lazy editors and refresh behavior are retained. |

Paper layout controls remain unavailable until the database upgrade is present. History retains read/export compatibility with the current database while its new mutation controls await the upgrade.

## Verification

- Full automated suite: **208 passing, 0 failing** in the final run. Tests use synthetic records, isolated PGlite databases and mocked print submissions.
- ESLint: passed.
- Production build with TypeScript validation: passed in `.next/verification`, with background workers disabled. The live `.next` build was retained.
- Both new PowerShell scripts passed parser validation.
- Database tests cover repeatable migration application, role restrictions, reservations without premature stage changes, exact job identity, lost-response recovery, multiple-file completion, finishing checks, safe replacement runs, import rollback, immutable completion records and actual dispatch algorithm selection.
- Queue isolation was tested with 600 Scheduled history fixtures preceding a Walk-in sample; the Walk-in statistics retain the Walk-in sample and exclude Scheduled durations.
- Real generated PDF pixels were checked for image movement, aspect ratio, solid/dashed/dotted borders and orientation. Source PDFs remain unchanged when no derived layout is requested.
- Browser checks used the actual preview and layout-control components with a synthetic image and an isolated conversion server. Desktop customer/admin canvases had identical dimensions and visually matching content. At a 390 px phone viewport, the document width was 375 px, with no horizontal overflow. Borders, orientation, arrow movement, offsets after reload and direct dragging worked; no console errors were recorded.
- No live orders, approvals, emails or physical print jobs were created by these verification tools. The existing dashboard's normal background work is separate from these tests.

Evidence:

- `output/improvements-tests.log`
- `output/improvements-lint.log`
- `output/improvements-build.log`
- `output/improvements-browser-check.json`
- `output/improvements-desktop-preview.png`
- `output/improvements-mobile-preview.png`
- `output/improvements-readiness.json`

The Windows sandbox denied an atomic file replacement in the original baseline tests and later denied a generated build-directory operation. Final tests and the isolated build were therefore run with normal host file access. These were environment permissions, not simulated successful results.

## Required activation steps

1. Apply **`app/supabase/migrations/20261027170000_multi_printer_dispatch.sql`** after the verified print workflow migration. It advances the print workflow contract to version 2 while retaining data contract version 3. Print throughput now follows the number of ready physical printer queues on the server, independent of the 0–2 staff slots used for queue estimates. A reserved order is skipped for dispatch until its Windows acceptance is recorded, so a slow submission does not block a second printer.
2. Install/connect the shop's actual printer and its driver on the Windows server that runs this app. Read-only discovery found **Adobe PDF, Microsoft Print to PDF and OneNote only**, with no installed physical printer. The spooler is running and the bundled Sumatra engine is available.
3. Open PowerShell **as Administrator under the same Windows account that runs the dashboard**, change to `app`, and run `./scripts/enable-print-monitoring.ps1`. Logging is enabled, but the dashboard account currently cannot read the PrintService Operational events. The updated script grants read access only to that log, verifies the setting, and submits no print job. Restart the dashboard afterward.
4. From `app`, run `node scripts/improvement-readiness.mjs --require-database`. This is a read-only check; it writes the readiness report and returns a nonzero exit code if the database upgrade is missing.
5. After database approval/setup, restart the shop server to build and activate the updated source. The current saved dashboard process is recorded in `output/retained-dashboard.pid`; inspect that process before stopping it. Then use the existing **Run Dashboard.bat** launcher. Opening the launcher while the old server is already running does not replace that server.
6. Verify a small, expressly selected test order on the physical printer: paper size, color, copies, image position, border, acceptance, job identity, successful completion, a printer error and remaining-side recovery. Check the real driver’s printable margins and fit behavior. Windows completion is a print-service report, not an independent sensor certifying every physical sheet or finishing operation.

The supplied System Logo.png has now been applied as the default branding, with its original artwork and transparency preserved. See the activation record for the deployment and responsive-layout checks. CPM still needs real workflow task/dependency data before it can be selected for those orders.

Older manual-duplex receipts remain recoverable, but they are not automatically reclassified as verified whole-file completion. Staff must reconcile those historical runs rather than infer successful output from an old submission receipt.

## Main modified files

| Group | Files |
| --- | --- |
| Shared PDF layout and previews | `app/src/lib/printing/page-layout.ts`, `file-pdf.ts`, `app/src/lib/editor/document-preview.ts`, `app/src/components/preview/document-preview.tsx`, `app/src/app/api/files/preview/route.ts` |
| Customer controls | `app/src/components/order-flow/print-layout-controls.tsx`, `order-review-client.tsx`, `service-order-client.tsx`, `expanded-preview.tsx`, `app/src/lib/kiosk/print-options.ts`, customer CSS |
| Printer execution and observation | `app/src/lib/printing/send-to-printer.ts`, `print-ledger.ts`, `windows-job-monitor.ts`, `workflow-version.ts`, `app/src/lib/hardware/windows-printers.ts`, `app/src/lib/actions/reroute-print.ts`, `app/src/instrumentation.ts` |
| Native print helpers | `app/scripts/observe-order-print.ps1`, `enable-print-monitoring.ps1`, `improvement-readiness.mjs` |
| Order workflow/admin preview | `app/src/lib/actions/print-workflow.ts`, `admin-order-detail.ts`, `submit-order.ts`, `sop-operations.ts`, `app/src/components/admin/order-detail.tsx`, `order-ui.tsx`, `sop-order-checks.tsx`, `printer-status-panel.tsx`, Orders page |
| Queues | `app/src/lib/queue/order-sort.ts`, `scheduling.ts`, `queue-service.ts`, `app/src/lib/actions/queue-algorithm.ts`, `admin-data.ts`, `app/src/components/admin/queue-manager.tsx`, Queue redirect page |
| History | `app/src/lib/admin/history-record.ts`, `display.ts`, `app/src/lib/actions/order-history.ts`, History page, admin CSS, `app/src/lib/types/database.ts` |
| Database/build | `app/supabase/migrations/20261027_verified_print_workflow.sql`, `20261027170000_multi_printer_dispatch.sql`, `app/next.config.ts` |
| Verification | New workflow/layout/history tests, updated print/queue test dependency adapters, the isolated preview UI fixture and compatibility updates to the existing payment UI fixture |

The numbered architecture/SOP documents describe earlier releases. This report describes the prepared update and its remaining activation dependencies; it does not certify a completed live deployment.
