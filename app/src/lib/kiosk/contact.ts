export function contactError(source: string, name?: string, email?: string, phone?: string): string | null {
  if (source === 'online' && !name?.trim()) return 'Enter the full name of the person collecting the order.'
  if (source === 'online' && !email?.trim()) return 'Enter your email address so we can send your approved ticket.'
  if (email && !validContactEmail(email)) return 'Enter a valid email address.'
  if (source === 'online' && !phone?.trim()) return 'Enter your contact number.'
  if (phone && !/^\+?\d{7,15}$/.test(phone.replace(/[\s()-]/g, ''))) return 'Enter a valid contact number with 7–15 digits.'
  return null
}
export function validContactEmail(value: string): boolean {
  return value.length <= 254 && /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+$/i.test(value)
}
