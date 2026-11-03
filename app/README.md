# JNC System app

Read the [repository README](../README.md) for Windows/Node prerequisites, Supabase migrations, private environment setup and deployment guidance.

For a separate public customer ordering website, see the [Vercel ordering setup](../docs/VERCEL-ORDERING.md). The staff dashboard and physical printing remain on the Windows shop PC.

Run these commands from this folder:

```powershell
npm ci
Copy-Item .env.example .env.local
# Configure .env.local locally before operating the app.
npm test
npm run lint
npm run build
npm run start
```

Customer ordering: http://127.0.0.1:3100/order

Staff sign-in: http://127.0.0.1:3100/login?redirect=/admin

For shop LAN access, configure the server PC with a reserved LAN address, set `KIOSK_BIND_HOST=0.0.0.0` and `NEXT_PUBLIC_LAN_IP` in `.env.local`, then rebuild/restart. Staff and customers open `http://<server-lan-ip>:3100` from their own devices; `localhost` on a phone points to the phone itself. See the repository README for firewall, Supabase redirect and security setup.

For everyday local use, run `npm run local` or double-click **Run Dashboard.bat** in the repository root. The launcher saves and reuses an optimized production build, rebuilding after source or environment changes. For development use `npm run dev`. For publishing and deployment see [GitHub launch](../docs/GITHUB-LAUNCH.md). Keep actual keys, customer uploads and runtime databases out of Git.

The Windows launcher works relative to the extracted project folder. Install Node 24.18+ within Node 24, install dependencies with `npm ci`, and restore this PC's `.env.local` before launching. It reports missing prerequisites, waits up to 15 minutes for a first build, and detects an older server using the same port. Moving the project forces a fresh build. Startup logs are in the root `output/` folder.
