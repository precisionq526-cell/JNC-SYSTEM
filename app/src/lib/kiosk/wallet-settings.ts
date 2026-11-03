import type { PaymentAccount } from './payment'

export type WalletMethod = 'gcash' | 'maya'
export interface WalletSetting extends PaymentAccount { enabled: boolean }
export interface WalletSettings { accounts: WalletSetting[]; updatedAt: string | null }
export const INITIAL_GCASH = { method: 'gcash' as const, name: 'NO. A B......', number: '09944696323', enabled: true }
export const walletNumber = (value: string) => value.replace(/[\s()-]/g, '')
export function walletSettingError(account: WalletSetting): string | null {
  if (!['gcash', 'maya'].includes(account.method) || typeof account.enabled !== 'boolean') return 'Choose a valid wallet.'
  if (typeof account.name !== 'string' || account.name.length > 120 || /[\r\n]/.test(account.name)) return 'Use an account name of up to 120 characters.'
  if (typeof account.number !== 'string' || account.number && !/^(09\d{9}|\+639\d{9})$/.test(walletNumber(account.number))) return 'Enter a valid Philippine mobile wallet number.'
  if (account.enabled && (!account.name.trim() || !account.number && !account.qrImage)) return 'Enabled wallets need an account name and a number or QR image.'
  if (account.qrImage && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(account.qrImage) || account.qrImage.length > 1500000)) return 'Choose a valid QR image under 1 MB.'
  return null
}
