import { requireAdmin } from '@/lib/admin/require-admin'
import { ensureAutomaticPrinting, setAutomaticPrinting } from '@/lib/printing/automatic-print'
import { isCloudDeployment } from '@/lib/server/deployment'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
export async function GET() {
  const auth = await requireAdmin()
  if (!auth.ok) return Response.json({ok:false,error:auth.error},{status:401,headers})
  if (isCloudDeployment()) return Response.json({ok:false,error:'Open Settings on the Windows shop server to control printing.'},{status:409,headers})
  try { return Response.json({ok:true,data:ensureAutomaticPrinting(auth.userId)},{headers}) }
  catch { return Response.json({ok:false,error:'Automatic printing settings could not be read on this server.'},{status:503,headers}) }
}
export async function POST(request: Request) {
  const auth = await requireAdmin()
  if (!auth.ok) return Response.json({ok:false,error:auth.error},{status:401,headers})
  try {
    const origin = request.headers.get('origin')
    if (!origin || new URL(origin).host !== request.headers.get('host')) return Response.json({ok:false,error:'Printing settings must be changed from this app.'},{status:403,headers})
  } catch { return Response.json({ok:false,error:'Invalid request origin.'},{status:403,headers}) }
  if (isCloudDeployment()) return Response.json({ok:false,error:'Open Settings on the Windows shop server to control printing.'},{status:409,headers})
  let input: unknown
  try { input = await request.json() } catch { return Response.json({ok:false,error:'Choose Automatic or Manual printing.'},{status:400,headers}) }
  if (!input || typeof input !== 'object' || !('mode' in input) || typeof input.mode !== 'string' || !['automatic','manual'].includes(input.mode)
    || Object.keys(input).some(key => key !== 'mode')) return Response.json({ok:false,error:'Choose Automatic or Manual printing.'},{status:400,headers})
  try { return Response.json({ok:true,data:setAutomaticPrinting(auth.userId,input.mode === 'automatic')},{headers}) }
  catch { return Response.json({ok:false,error:'Printing mode could not be saved. Retry on the shop server.'},{status:503,headers}) }
}
