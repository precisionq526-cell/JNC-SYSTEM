import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'
import { publishLegacyEmails } from './lib/cloud-email-migration.mjs'
dotenv.config({ path: '.env.local', quiet: true })
const runtime = process.env.KIOSK_RUNTIME_PATH || path.join(process.env.KIOSK_LOCAL_PATH || 'C:\\KioskFiles', '.runtime')
const database = path.join(runtime, 'sop.sqlite')
let originalKey, wallet, legacyEmailJobs = []
if (fs.existsSync(database)) {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    const read = key => { const row = db.prepare('SELECT value FROM kv WHERE key=?').get(key); return row ? JSON.parse(row.value) : null }
    originalKey = read('local-signing-key'); wallet = read('wallet-settings-v1')
    legacyEmailJobs = db.prepare("SELECT value FROM kv WHERE key LIKE 'ticket-email:%' OR key LIKE 'ready-email:%' OR key LIKE 'received-email:%'").all().map(row => JSON.parse(row.value))
  } finally { db.close() }
}
const filename = '.env.cloud.local'
if (!fs.existsSync(filename)) {
  const key = process.env.KIOSK_TICKET_SIGNING_KEY || originalKey || randomBytes(32).toString('base64url')
  if (key.length < 32) throw Error('The existing ticket signing key is invalid.')
  fs.writeFileSync(filename, [
    '# Private shared values. Copy to the shop .env.local and Vercel environment settings.',
    'KIOSK_SHARED_ORDERS=1', 'KIOSK_TICKET_SIGNING_KEY=' + key,
    'KIOSK_UPLOAD_SIGNING_KEY=' + randomBytes(32).toString('base64url'),
    'CRON_SECRET=' + randomBytes(32).toString('base64url'), '',
  ].join('\n'), { flag: 'wx', mode: 0o600 })
  console.log('Shared configuration saved privately to app/.env.cloud.local. Existing ticket signatures were preserved.')
} else console.log('Keeping the existing app/.env.cloud.local; no signing keys were changed.')
if (process.argv.includes('--publish')) {
  if (!wallet) throw Error('Save the payment accounts in Admin > Settings on the shop PC before publishing.')
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key || key.includes('placeholder')) throw Error('Configure the shop Supabase environment first.')
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  await publishLegacyEmails(client, legacyEmailJobs)
  const saved = await client.from('cloud_order_settings').upsert([
    { key: 'wallet-settings-v1', value: wallet },
    { key: 'cloud-ordering-enabled', value: true },
  ])
  if (saved.error) throw Error('Shared settings could not be published. Apply the cloud ordering migration first.')
  console.log('Payment settings published and shared ticket email queue activated. Start the shop server with KIOSK_SHARED_ORDERS=1.')
} else console.log('No remote settings were changed. Use --publish only after applying the migration and stopping the old shop server.')
