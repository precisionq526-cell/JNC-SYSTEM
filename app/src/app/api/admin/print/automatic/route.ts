import { requireAdmin } from '@/lib/admin/require-admin'
import { ensureAutomaticPrinting } from '@/lib/printing/automatic-print'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
export async function GET() {
  const auth = await requireAdmin()
  if (!auth.ok) return Response.json({ok:false,error:auth.error},{status:401,headers})
  try { return Response.json({ok:true,data:ensureAutomaticPrinting(auth.userId)},{headers}) }
  catch { return Response.json({ok:false,error:'Automatic printing settings could not be read on this server.'},{status:503,headers}) }
}
export async function POST() {
  const auth = await requireAdmin()
  if (!auth.ok) return Response.json({ok:false,error:auth.error},{status:401,headers})
  return Response.json({ok:false,error:'Automatic printing is always enabled. There is no manual pause switch.'},{status:405,headers:{...headers,Allow:'GET'}})
}
