import 'server-only'
import { cacheValue, cachedValue } from '@/lib/sop/local-store'
import { paymentAccounts } from '@/lib/kiosk/payment'
import { INITIAL_GCASH, type WalletSettings } from '@/lib/kiosk/wallet-settings'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { isCloudDeployment, sharedOrdersEnabled } from './deployment'

export function loadWalletSettings(): WalletSettings {
  const saved = cachedValue<WalletSettings>('wallet-settings-v1')?.value
  if (saved) return saved
  const configured = paymentAccounts(process.env)
  return { accounts: [configured.find(a => a.method === 'gcash') ? { ...configured.find(a => a.method === 'gcash')!, enabled: true } : { ...INITIAL_GCASH },
    configured.find(a => a.method === 'maya') ? { ...configured.find(a => a.method === 'maya')!, enabled: true } : { method: 'maya', name: '', number: '', enabled: false }], updatedAt: null }
}
export function saveWalletSettings(settings: WalletSettings) { cacheValue('wallet-settings-v1', settings) }
export function configuredWalletAccounts() { return loadWalletSettings().accounts.filter(account => account.enabled) }

export async function sharedWalletSettings(): Promise<WalletSettings> {
  if (!sharedOrdersEnabled()) return loadWalletSettings()
  let result
  try {
    result = await supabaseAdmin.from('cloud_order_settings').select('value').eq('key', 'wallet-settings-v1').maybeSingle()
    if (result.error) throw new Error('Online payment settings could not be loaded. Check the shared database setup before paying.')
  } catch (error) { if (isCloudDeployment()) throw error; return loadWalletSettings() }
  if (result.data) {
    const settings = result.data.value as WalletSettings
    if (!isCloudDeployment()) saveWalletSettings(settings)
    return settings
  }
  if (isCloudDeployment()) throw new Error('The shop must publish its payment accounts before accepting online orders.')
  const local = loadWalletSettings()
  await saveSharedWalletSettings(local)
  return local
}
export async function saveSharedWalletSettings(settings: WalletSettings) {
  if (sharedOrdersEnabled()) {
    const saved = await supabaseAdmin.from('cloud_order_settings').upsert({ key: 'wallet-settings-v1', value: settings, updated_at: new Date().toISOString() })
    if (saved.error) throw new Error('Payment accounts could not be published. Check the shared database setup.')
  }
  if (!isCloudDeployment()) saveWalletSettings(settings)
}
export async function onlineWalletAccounts() {
  return (await sharedWalletSettings()).accounts.filter(account => account.enabled)
}
