'use client'
import { useState } from 'react'
import type { checkPrintSetup } from '@/lib/printing/print-setup'
type Setup = Awaited<ReturnType<typeof checkPrintSetup>>

export function PrintSetupCheck({printerName}: {printerName?: string}) {
  const [setup,setSetup] = useState<Setup|null>(null), [error,setError] = useState(''), [busy,setBusy] = useState(false)
  const check = async () => {
    setBusy(true);setError('')
    try {
      const params = new URLSearchParams(printerName ? {printerName} : {})
      const response = await fetch('/api/admin/print/check?' + params,{cache:'no-store',signal:AbortSignal.timeout(20_000)})
      const result = await response.json()
      if (!result.ok) throw Error(result.error ?? 'Printing setup could not be checked.')
      setSetup(result.data)
    } catch(error) {setError(error instanceof Error?error.message:'Printing setup could not be checked.')}
    finally {setBusy(false)}
  }
  return <details className="order-detail-summary"><summary>Printing not working on this PC? Check setup</summary>
    <p>This checks the PC running Run Dashboard.bat. Printers connected only to another browsing PC must also be installed or shared to this server.</p>
    <button type="button" className="button button-outline" disabled={busy} onClick={()=>void check()}>{busy?'Checking this server…':'Check printing setup'}</button>
    {error&&<p role="alert" className="sop-error">{error}</p>}
    {setup&&<div role="status"><p><strong>Print server: {setup.computerName}</strong> · Windows account: {setup.account ?? 'Not reported'}</p>
      <p>Print engine: {setup.engineAvailable?'Found':'Missing'} · Runtime folder: {setup.runtimeWritable?'Writable':'Not writable'} · Spooler: {setup.spoolerRunning?'Running':'Unavailable'}</p>
      {printerName&&<p>Selected printer installed for this account: {setup.selectedPrinterInstalled?'Yes':'No / unavailable'}</p>}
      {setup.ready?<p>Setup checks passed. If sending still fails, copy the exact error below the print button and verify that Windows can print a test page to this queue.</p>:<ul>{setup.issues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
      <button type="button" className="button button-outline" onClick={()=>{
        const url=URL.createObjectURL(new Blob([JSON.stringify(setup,null,2)],{type:'application/json'}))
        const link=document.createElement('a');link.href=url;link.download='JNC-print-check-'+setup.computerName+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
      }}>Download setup report</button></div>}
  </details>
}
