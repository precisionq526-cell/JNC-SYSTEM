/** The cloud deployment accepts orders; the Windows installation owns hardware. */
export function isCloudDeployment() {
  return process.env.VERCEL === '1' || process.env.KIOSK_DEPLOYMENT === 'cloud'
}

export function sharedOrdersEnabled() {
  return isCloudDeployment() || process.env.KIOSK_SHARED_ORDERS === '1'
}
