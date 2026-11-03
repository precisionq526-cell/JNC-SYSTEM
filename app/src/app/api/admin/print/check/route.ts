import path from 'node:path'
import { requireAdmin } from '@/lib/admin/require-admin'
import { checkPrintSetup } from '@/lib/printing/print-setup'
import { runtimePath } from '@/lib/sop/local-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' }, auth = await requireAdmin()
  if (!auth.ok) return Response.json({ok:false,error:auth.error},{status:401,headers})
  const printerName = new URL(request.url).searchParams.get('printerName') ?? undefined
  if (printerName && (printerName.length > 256 || printerName.includes('\0'))) return Response.json({ok:false,error:'Invalid printer name.'},{status:400,headers})
  try { return Response.json({ok:true,data:await checkPrintSetup(path.join(runtimePath(),'print-receipts'),printerName)},{headers}) }
  catch { return Response.json({ok:false,error:'Printing setup could not be checked on this server.'},{status:503,headers}) }
}
