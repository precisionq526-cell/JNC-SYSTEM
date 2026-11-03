'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { announceOrdersChanged } from '@/lib/admin/order-events'
export function ReopenPrintButton({orderId}:{orderId:string}) {
  const router=useRouter()
  const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
  return <details><summary>Still printing or output unfinished?</summary><p>Return this order to the Printing lane for inspection. This does not send another print.</p><label className="order-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)}/>I checked that the physical output is still unfinished.</label><button type="button" className="button button-outline" disabled={!confirmed||busy} onClick={async()=>{setBusy(true);setError('');try{const response=await fetch('/api/admin/print/reopen',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId,confirmed:true})});const result=await response.json();if(!response.ok||!result.ok)throw Error(result.error??'The order could not be returned to Printing.');announceOrdersChanged();router.push('/admin/orders/'+orderId+'#print-status')}catch(failure){setError(failure instanceof Error?failure.message:'Refresh and retry.')}finally{setBusy(false)}}}>Return to Printing lane</button>{error&&<p role="alert" className="order-error">{error}</p>}</details>
}
