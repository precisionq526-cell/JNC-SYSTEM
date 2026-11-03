'use server'
import sharp from 'sharp'
import { requireAdmin } from '@/lib/admin/require-admin'
import { sharedWalletSettings, saveSharedWalletSettings } from '@/lib/server/wallet-settings'
import { walletNumber, walletSettingError, type WalletSetting } from '@/lib/kiosk/wallet-settings'
import { paymentReceiptMatches } from '@/lib/kiosk/payment'
import { ticketEmailConfiguration, ticketEmailSummary, retryTicketEmails } from '@/lib/server/ticket-email'
import { sharedOrdersEnabled } from '@/lib/server/deployment'
import { cloudTicketEmailSummary, retryCloudTicketEmails } from '@/lib/server/cloud-ticket-email'

export async function getWalletSettingsAction() {
  const auth = await requireAdmin(); if (!auth.ok) return auth
  return { ok: true as const, data: { ...await sharedWalletSettings(), email: ticketEmailConfiguration(), emailQueue: sharedOrdersEnabled() ? await cloudTicketEmailSummary() : ticketEmailSummary() } }
}
export async function saveWalletSettingsAction(form: FormData) {
  const auth = await requireAdmin(); if (!auth.ok) return auth
  try {
    const raw = form.get('accounts')
    if (typeof raw !== 'string' || raw.length > 2000) throw Error('Invalid wallet settings.')
    const rows = JSON.parse(raw) as WalletSetting[]
    if (!Array.isArray(rows) || rows.length !== 2 || new Set(rows.map(a => a.method)).size !== 2) throw Error('Configure GCash and Maya separately.')
    const previous = await sharedWalletSettings()
    const accounts: WalletSetting[] = []
    for (const row of rows) {
      if (!['gcash', 'maya'].includes(row.method)) throw Error('Invalid wallet.')
      let qrImage = form.get(row.method + '-remove-qr') === 'true' ? undefined : previous.accounts.find(a => a.method === row.method)?.qrImage
      const file = form.get(row.method + '-qr')
      if (file instanceof File && file.size) {
        if (file.size > 1024 * 1024 || !['image/png','image/jpeg','image/webp'].includes(file.type)) throw Error('Upload a PNG, JPG or WebP QR image under 1 MB.')
        const bytes = Buffer.from(await file.arrayBuffer())
        if (!paymentReceiptMatches(bytes, file.type)) throw Error('The QR image does not match its file type.')
        const image = await sharp(bytes, { limitInputPixels: 16000000 }).rotate().resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true }).png().toBuffer()
        if (image.length > 1024 * 1024) throw Error('The QR image is too large. Choose a smaller image.')
        qrImage = 'data:image/png;base64,' + image.toString('base64')
      }
      const account = { method: row.method, enabled: row.enabled, name: typeof row.name === 'string' ? row.name.trim() : '', number: typeof row.number === 'string' ? walletNumber(row.number) : '', qrImage }
      const error = walletSettingError(account); if (error) throw Error(error)
      accounts.push(account)
    }
    const settings = { accounts, updatedAt: new Date().toISOString() }
    await saveSharedWalletSettings(settings)
    return { ok: true as const, data: settings }
  } catch (error) { return { ok: false as const, error: error instanceof Error ? error.message : 'Wallet settings could not be saved.' } }
}
export async function retryTicketEmailsAction() {
  const auth = await requireAdmin(); if (!auth.ok) return auth
  if (sharedOrdersEnabled()) await retryCloudTicketEmails()
  else retryTicketEmails()
  return { ok: true as const }
}
