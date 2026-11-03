// Run interactively on the shop PC. Never paste its output file into chat or Git.
import http from 'node:http'
import fs from 'node:fs/promises'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import dotenv from 'dotenv'
dotenv.config({ path: '.env.local', quiet: true })
const client = process.env.GOOGLE_CONVERSION_CLIENT_ID, secret = process.env.GOOGLE_CONVERSION_CLIENT_SECRET
if (!client || !secret) throw Error('Set GOOGLE_CONVERSION_CLIENT_ID and GOOGLE_CONVERSION_CLIENT_SECRET privately in app/.env.local first.')
const port = 53682, redirect = 'http://127.0.0.1:' + port + '/callback'
const state = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url')
const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
url.search = new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file',
  access_type: 'offline', prompt: 'consent', state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString()
let busy = false
const server = http.createServer(async (request, response) => {
  const incoming = new URL(request.url, redirect)
  if (incoming.pathname !== '/callback') { response.writeHead(404).end(); return }
  const supplied = Buffer.from(incoming.searchParams.get('state') || ''), expected = Buffer.from(state)
  if (busy || supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || !incoming.searchParams.get('code')) { response.writeHead(400).end('Authorization was not completed. Return to the setup terminal.'); return }
  busy = true
  try {
    const result = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code: incoming.searchParams.get('code'), client_id: client,
      client_secret: secret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }), signal: AbortSignal.timeout(20000) })
    const data = await result.json()
    if (!result.ok || !data.refresh_token) throw Error('Google did not issue an offline refresh token.')
    await fs.writeFile('.env.google-conversion.local', 'GOOGLE_CONVERSION_REFRESH_TOKEN=' + data.refresh_token + '\n', { mode: 0o600 })
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Google conversion is authorized. You may close this tab. Copy the private setting from .env.google-conversion.local into the server environment.')
    console.log('Authorization saved to app/.env.google-conversion.local. Keep that file private; copy its setting into your server environment.')
  } catch {
    response.writeHead(502).end('Authorization failed. Check the OAuth client settings, then run setup again.')
    process.exitCode = 1
  } finally { server.close(); clearTimeout(timeout) }
})
const timeout = setTimeout(() => { console.error('Authorization timed out. Run this script again when ready.'); server.close(); process.exitCode = 1 }, 300000)
server.on('error', () => { clearTimeout(timeout); console.error('Could not open the local authorization callback on port ' + port); process.exitCode = 1 })
server.listen(port, '127.0.0.1', () => { console.log('Authorize the shop Google account by opening this URL:\n' + url.href) })
