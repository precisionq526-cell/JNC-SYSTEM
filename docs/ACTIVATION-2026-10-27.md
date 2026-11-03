# J&C activation — 27 October 2026

The 28 October read-only check reports print workflow version 2 and data contract version 3. The Windows-ready release includes version 3 in UPDATE DATABASE.sql for engine-only submission receipts and staff-confirmed completion. The owner chose to apply this SQL update themselves; it has not been applied by the agent.

- Customer ordering: http://127.0.0.1:3100/order
- Staff sign-in: http://127.0.0.1:3100/login?redirect=/admin
- Production build: 9_h8wrDnj_Jim8GSIRABd
- Server process: 27540; recorded in output/active-dashboard.pid.
- Production startup uses the saved optimized build. Background workers are enabled.

## Verified at activation

- Normal production build and TypeScript validation passed.
- Customer pages and their assets return HTTP 200.
- Protected admin routes redirect unauthenticated visitors to normal sign-in.
- Private payment/student-proof routes reject unauthenticated requests.
- The new print-run, finishing-check and imported-history tables are readable.
- Saved queue algorithms, history reads and dispatch reads are available.
- Windows PrintService Operational completion logging is enabled. A read-only access check showed the dashboard account cannot yet read the completion events; rerun `app/scripts/enable-print-monitoring.ps1` as Administrator under the dashboard account, then restart the dashboard.
- File synchronization is running with no reported error.
- Order maintenance is connected with zero pending reconciliation requests and no reported error.
- Existing shop settings were preserved: intake online, two processing staff slots, default project dispatch algorithms.
- A previous generated build was preserved; its path is recorded in output/activation-backup-path.txt.

## Remaining setup

1. Install/connect the actual physical printer and its Windows driver. Current discovery still reports only Adobe PDF, Microsoft Print to PDF and OneNote. No physical test print was submitted, and physical printing is not certified.
2. Refresh any J&C browser tabs that were open before deployment. They may still contain old server-action references. Fresh pages and assets passed the live checks.


Gmail SMTP authentication for precisionq526@gmail.com is configured and was verified successfully; verification sent no test email. The dashboard restarted on the saved production build, and ticket email processing is active. Evidence is in output/email-live-check.json.\r\n\r\nThe supplied System Logo.png is now the default system branding for customer, sign-in and admin headers. Its original PNG bytes and transparency are preserved; only empty canvas space is excluded from the displayed logo. Existing browser-specific custom logo settings remain available. Lint, the production build, optimized-image delivery, and desktop/phone header checks passed. Evidence is in output/logo-live-check.json, output/logo-browser-check.json, output/logo-build.log and output/logo-lint.log. Real CPM workflow task/dependency data remain a separate feature input.

## Evidence

- output/activation-build.log
- output/activation-server.log and activation-server-error.log
- output/activation-status.json
- output/activation-workers.json
- output/improvements-readiness.json
- output/sop-live-smoke.json
- output/print-monitoring-activation.log

The activation smoke checks created no orders, approved no payments and submitted no print jobs. Normal application background maintenance resumes as part of running the system.
