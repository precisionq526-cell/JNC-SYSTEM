'use server'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {PDFDocument} from 'pdf-lib'
import {requireAdmin} from '@/lib/admin/require-admin'
import {supabaseAdmin} from '@/lib/supabase/admin'
import {scanWindowsPrinters} from '@/lib/hardware/windows-printers'
import {isUuid} from '@/lib/utils/uuid'
import {runtimePath} from '@/lib/sop/local-store'
import {ticketIsHeld} from '@/lib/sop/workflow'
import {remainingSpoolPages} from '@/lib/printing/reroute-plan'
import {printerPaperKind} from '@/lib/printing/print-plan'
import {readPrintReceipt,submitPrintOnce} from '@/lib/printing/print-ledger'
import {observeWindowsPrint,type PrintEvidence} from '@/lib/printing/windows-job-monitor'
import {canAttemptPrint} from '@/lib/printing/printer-readiness'
export async function reroutePrintAction(input:{requestId:string;sourceRequestId:string;orderId:string;targetPrinter:string;jobId:number;printedSides:number;confirmed:boolean}) {
  const auth=await requireAdmin();if(!auth.ok)return auth
  try{
    if(![input.requestId,input.sourceRequestId,input.orderId].every(isUuid)||typeof input.targetPrinter!=='string'||input.targetPrinter.length>256||!Number.isInteger(input.jobId)||input.jobId<1||input.confirmed!==true)throw Error('Confirm the source job, actual printed output, and target printer.')
    const folder=path.join(runtimePath(),'print-receipts'),fingerprint=createHash('sha256').update(JSON.stringify(['reroute',input.sourceRequestId,input.targetPrinter,input.printedSides])).digest('hex')
    const cached=await readPrintReceipt<Record<string,unknown>>(folder,input.requestId,fingerprint);if(cached)return {ok:true as const,receipt:cached}
    const [source,order,scan]=await Promise.all([supabaseAdmin.from('audit_log').select('metadata').eq('id',input.sourceRequestId).eq('event_type','print_submitted').single(),supabaseAdmin.from('orders').select('*').eq('id',input.orderId).single(),scanWindowsPrinters({force:true,printerName:input.targetPrinter})])
    const metadata=source.data?.metadata as Record<string,unknown>|undefined
    if(scan.spoolerRunning===false)throw Error('The Windows print spooler is stopped. Run Fix Printer Setup.bat, then refresh printers.')
    if(source.error || !metadata || metadata.orderId!==input.orderId || order.error || !order.data)throw Error('The original print receipt could not be verified.')
    if(ticketIsHeld(order.data)||!['processing','pending','queued'].includes(order.data.status))throw Error('This order is not eligible for print recovery.')
    const version=await supabaseAdmin.rpc('print_workflow_version')
    if(version.error || Number(version.data)<6)throw Error('Apply this package\'s UPDATE DATABASE.sql (workflow version 6) before recovering prints.')
    const printer=scan.printers.find(p=>p.name===input.targetPrinter)
    if(!printer||!canAttemptPrint(printer)||printer.name===metadata.printerName)throw Error('Choose another available physical printer.')
    const printerCapacity=scan.printers.filter(canAttemptPrint).length
    const duplex=metadata.spoolDuplex===true
    if(duplex && printer.supportsDuplex!==true)throw Error('Automatic duplex recovery requires a duplex-capable target. Reconcile manual sides separately.')
    if(metadata.monochrome===false && printer.supportsColor===false)throw Error('The target cannot print this color job.')
    if(metadata.spoolSnapshotName!==input.sourceRequestId+'.pdf'||typeof metadata.spoolSha256!=='string')throw Error('This older print has no retained spool snapshot. Use the staff-reviewed reprint procedure.')
    const sourcePdf=await fs.readFile(path.join(folder,'snapshots',input.sourceRequestId+'.pdf'))
    if(createHash('sha256').update(sourcePdf).digest('hex')!==metadata.spoolSha256)throw Error('The saved spool snapshot changed. Reconcile it before reprinting.')
    const document=await PDFDocument.load(sourcePdf),pages=remainingSpoolPages(document.getPageCount(),input.printedSides,duplex),remaining=await PDFDocument.create()
    for(const page of await remaining.copyPages(document,pages.map(n=>n-1)))remaining.addPage(page)
    remaining.setTitle('JNC-'+input.requestId)
    const bytes=Buffer.from(await remaining.save()),paper=String(metadata.paper),kind=printerPaperKind(paper,printer.paperSizes ?? [])
    const settings=['fit',metadata.monochrome===true?'monochrome':'color',duplex?'duplexlong':'simplex','paper='+kind,'1x'].join(',')
    const snapshot=path.join(folder,'snapshots',input.requestId+'.pdf'),prepared=snapshot
    const receipt={requestId:input.requestId,orderId:input.orderId,fileId:metadata.fileId,printerName:printer.name,pages,copies:1,paper,side:metadata.side ?? 'all',manualCopy:metadata.manualCopy ?? 1,submittedAt:new Date().toISOString(),warning:null as string|null,evidence:undefined as PrintEvidence|undefined,sourceRequestId:input.sourceRequestId,confirmedPrintedSides:input.printedSides}
    const audit={id:input.requestId,event_type:'print_submitted',entity_type:'order_file',entity_id:String(metadata.fileId),actor_id:auth.userId,actor_role:'admin',metadata:{...receipt,monochrome:metadata.monochrome===true,spoolDuplex:duplex,spoolSnapshotName:input.requestId+'.pdf',spoolSha256:createHash('sha256').update(bytes).digest('hex'),recovery:true}}
    const configuredEngine=process.env.SUMATRA_PDF_PATH
    const executable=configuredEngine && await fs.access(configuredEngine).then(()=>true,()=>false)?configuredEngine:path.join(process.cwd(),'vendor','sumatra','SumatraPDF-3.6.1-64.exe');await fs.access(executable)
      const result=await submitPrintOnce(folder,input.requestId,fingerprint,async()=>{
        await fs.mkdir(path.dirname(snapshot),{recursive:true});await fs.writeFile(snapshot,bytes,{flag:'wx'})
        await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(process.cwd(),'scripts','cancel-order-print-job.ps1'),'-PrinterName',String(metadata.printerName),'-JobId',String(input.jobId),'-ExpectedRequestId',input.sourceRequestId,'-MaximumPrintedSides',String(input.printedSides)],{windowsHide:true,timeout:15000})
        const adopted=await supabaseAdmin.rpc('adopt_legacy_print',{p_request_id:input.sourceRequestId,p_actor_id:auth.userId});if(adopted.error)throw Error(adopted.error.message)
        const cancelled=await supabaseAdmin.rpc('observe_order_print',{p_request_id:input.sourceRequestId,p_state:'cancelled',p_evidence:{requestId:input.sourceRequestId,printerName:metadata.printerName,jobId:input.jobId,state:'cancelled',source:'verified_windows_cancellation'},p_error:'Original Windows job cancelled for staff-reviewed remaining-side recovery'})
        if(cancelled.error)throw Error(cancelled.error.message)
        const runKey=createHash('sha256').update(JSON.stringify([input.orderId,metadata.fileId,receipt.side,receipt.manualCopy,input.sourceRequestId])).digest('hex')
        const claim=await supabaseAdmin.rpc('claim_order_print',{p_request_id:input.requestId,p_order_id:input.orderId,p_file_id:metadata.fileId,p_printer:printer.name,p_run_key:runKey,p_actor_id:auth.userId,p_side:receipt.side,p_manual_copy:receipt.manualCopy,p_reprint_of:input.sourceRequestId,...(Number(version.data)>=2?{p_printer_capacity:printerCapacity}:{})});if(claim.error)throw Error(claim.error.message)
        const started=await supabaseAdmin.rpc('begin_order_print',{p_request_id:input.requestId,p_actor_id:auth.userId,p_server_name:scan.computerName ?? null});if(started.error)throw Error(started.error.message)
        const evidence=await observeWindowsPrint({requestId:input.requestId,printerName:printer.name,since:receipt.submittedAt,engine:executable,documentPath:prepared,settings})
        if(scan.computerName)evidence.serverName=scan.computerName
        if(evidence.state!=='submitted' && (!evidence.jobId || !['accepted','printing','completed'].includes(evidence.state)))throw Error(evidence.error ?? 'The replacement printer did not confirm acceptance.')
        receipt.evidence=evidence;Object.assign(audit.metadata,{evidence})
      },receipt,audit)
      // The existing ledger sync uploads this audit if a cloud interruption occurs here.
      const accepted=await supabaseAdmin.rpc(result.evidence?.state==='submitted'?'submit_order_print':'accept_order_print',{p_request_id:input.requestId,p_evidence:result.evidence})
      if(accepted.error)result.warning='Windows accepted the replacement job. Order synchronization will retry; do not resend it.'
      else if(result.evidence?.state==='completed')await supabaseAdmin.rpc('observe_order_print',{p_request_id:input.requestId,p_state:'completed',p_evidence:result.evidence,p_error:null})
      await supabaseAdmin.from('audit_log').upsert(audit,{onConflict:'id',ignoreDuplicates:true})
      return {ok:true as const,receipt:result}
  }catch(error){return {ok:false as const,error:error instanceof Error?error.message:'Re-routing could not be confirmed. Check both Windows queues before retrying.'}}
}
