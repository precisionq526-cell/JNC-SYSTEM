import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'
import { isCloudDeployment } from '@/lib/server/deployment'

export async function proxy(request: NextRequest) {
  if (isCloudDeployment()) {
    if (request.nextUrl.pathname.startsWith('/admin')) return NextResponse.redirect(new URL('/order', request.url))
    if (request.nextUrl.pathname.startsWith('/api/')) return NextResponse.json({ error: 'These controls are available on the shop PC.' }, { status: 404 })
  }
  if (request.nextUrl.pathname.startsWith('/api/')) return NextResponse.next()
  return await updateSession(request)
}

export const config = {
  // Customer pages and public editor assets do not need a staff session refresh.
  // Admin APIs and server actions also check authorization in their handlers.
  matcher: ['/admin/:path*', '/login', '/api/admin/:path*', '/api/hardware/:path*', '/api/open-local-file', '/api/open-folder'],
}
