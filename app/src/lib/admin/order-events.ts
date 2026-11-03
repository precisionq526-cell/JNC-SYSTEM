export const ADMIN_ORDERS_CHANGED = 'jnc:orders-changed'
export function announceOrdersChanged() {
  window.dispatchEvent(new Event(ADMIN_ORDERS_CHANGED))
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(ADMIN_ORDERS_CHANGED)
    channel.postMessage('refresh'); channel.close()
  }
}
