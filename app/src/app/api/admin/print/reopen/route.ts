import { reopenPrintOrderAction } from '@/lib/actions/print-workflow'
export const runtime = 'nodejs'
export async function POST(request: Request) {
  try {
    const origin=request.headers.get('origin')
    if(!origin||new URL(origin).host!==request.headers.get('host'))return Response.json({ok:false,error:'Use the dashboard to return this order to Printing.'},{status:403})
    const input=await request.json(),result=await reopenPrintOrderAction(input.orderId,input.confirmed)
    return Response.json(result,{status:result.ok?200:422})
  }catch{return Response.json({ok:false,error:'The order could not be updated. Refresh and retry.'},{status:500})}
}
