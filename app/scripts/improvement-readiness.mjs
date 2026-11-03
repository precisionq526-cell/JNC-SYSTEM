// Read-only activation check. Never applies SQL, changes an order, enables logging,
// submits a print, or restarts the shop server.
import fs from 'node:fs/promises'
import path from 'node:path'
import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { typescriptLoader } from './lib/load-typescript.mjs'
config({ path: '.env.local', quiet: true })
const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const [contract, workflow] = await Promise.all([client.rpc('kiosk_data_contract_version'), client.rpc('print_workflow_version')])
const laneOptions = { 'Transaction Type': 'schedule' }
const laneFilters = await Promise.all([
  client.from('orders').select('id', { count: 'exact', head: true }).contains('service_options', laneOptions),
  client.from('orders').select('id', { count: 'exact', head: true }).not('service_options', 'cs', JSON.stringify(laneOptions)),
])
const load = typescriptLoader()
let printers = null, printerError = null
try { printers = await (await load('src/lib/hardware/windows-printers.ts')).scanWindowsPrinters() }
catch (error) { printerError = error.message }
let printEngineAvailable = false
try { await fs.access(process.env.SUMATRA_PDF_PATH || path.join(process.cwd(), 'vendor', 'sumatra', 'SumatraPDF-3.6.1-64.exe')); printEngineAvailable = true } catch {}
let liveAppServing = false
try { const response = await fetch('http://127.0.0.1:3100/order', { signal: AbortSignal.timeout(10000) }); liveAppServing = response.status === 200 && (await response.text()).includes('customer-shell') } catch {}
const report = {
  checkedAt: new Date().toISOString(), readOnly: true, existingDataContract: contract.data ?? null,
  verifiedWorkflowReady: !workflow.error && Number(workflow.data) >= 6, workflowErrorCode: workflow.error?.code ?? null,
  liveAppServing, laneFiltersSupported: laneFilters.every(result => !result.error), printEngineAvailable, completionLoggingEnabled: printers?.completionLoggingEnabled ?? null, completionLoggingReadable: printers?.completionLoggingReadable ?? null,
  physicalPrinters: printers?.printers.map(p => ({ name: p.name, status: p.status, driver: p.driverName })) ?? [],
  virtualPrinters: printers?.virtualPrinters.map(p => p.name) ?? [], printerError,
  liveOrdersCreated: 0, liveOrdersChanged: 0, emailsSent: 0, physicalPrints: 0,
}
await fs.mkdir('../output', { recursive: true })
await fs.writeFile('../output/improvements-readiness.json', JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
if (process.argv.includes('--require-database') && !report.verifiedWorkflowReady) process.exitCode = 1
