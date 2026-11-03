import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'

const execute=promisify(execFile),marker=randomUUID(),printer='JNC [Front] Café, USB'
const ps=value=>"'"+value.replaceAll("'","''")+"'"
const scripts=path.resolve('scripts')
const harness=`
  $ErrorActionPreference='Stop'
  [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
  function Get-Service { [pscustomobject]@{Status='Running'} }
  function Get-PrintJob { throw 'PrintManagement module unavailable' }
  function Get-CimInstance { @(
    [pscustomobject]@{Name=${ps(printer+', 17')};JobId=17;Document=${ps('JNC-'+marker)};JobStatus='Printing';TotalPages=8;PagesPrinted=2;TimeSubmitted=[DateTime]'2026-10-29T08:00:00Z'},
    [pscustomobject]@{Name=${ps('Another printer, 17')};JobId=17;Document='Another document';PagesPrinted=0}
  ) }
`
async function powershell(code){return execute('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',code],{encoding:'utf8',windowsHide:true,timeout:15000})}

test('Windows 10 CIM queue fallback returns only the exact queue and serializes timestamps',{skip:process.platform!=='win32'},async()=>{
  const {stdout}=await powershell(harness+`& ${ps(path.join(scripts,'read-print-jobs.ps1'))} -PrinterName ${ps(printer)}`)
  const rows=JSON.parse(stdout.replace(/^\uFEFF/,''))
  assert.equal(rows.length,1);assert.equal(rows[0].id,17);assert.equal(rows[0].printedPages,2)
  assert.match(rows[0].submittedAt,/2026-10-29T/)
})

test('an active Printing flag takes precedence over a simultaneous Complete flag',{skip:process.platform!=='win32'},async()=>{
  const {stdout}=await powershell(harness+`
    function Get-PrintJob { [pscustomobject]@{ID=17;DocumentName=${ps('JNC-'+marker)};JobStatus='Printing, Complete'} }
    & ${ps(path.join(scripts,'observe-order-print.ps1'))} -PrinterName ${ps(printer)} -RequestId ${ps(marker)} -Since ${ps(new Date().toISOString())}
  `)
  const observation=JSON.parse(stdout.replace(/^\uFEFF/,''))
  assert.equal(observation.state,'printing');assert.equal(observation.completionSource,null)
})

test('CIM recovery removes only the verified document on the exact printer',{skip:process.platform!=='win32'},async()=>{
  const {stdout}=await powershell(harness+`
    $global:removed=$null
    function Remove-CimInstance { param([Parameter(ValueFromPipeline=$true)]$InputObject) process {
      if($InputObject.Name -ne ${ps(printer+', 17')}){throw 'Wrong queue instance'}
      $global:removed=$InputObject.Name
    } }
    $originalCim=(Get-Command Get-CimInstance).ScriptBlock
    function Get-CimInstance { if(!$global:removed){& $originalCim} }
    & ${ps(path.join(scripts,'cancel-order-print-job.ps1'))} -PrinterName ${ps(printer)} -JobId 17 -ExpectedRequestId ${ps(marker)} -MaximumPrintedSides 2
  `)
  assert.equal(JSON.parse(stdout).removed,true)
})

test('CIM recovery refuses a different document or unaccounted printed pages',{skip:process.platform!=='win32'},async()=>{
  for(const [id,sides,expected] of [[randomUUID(),2,/does not match/],[marker,1,/more printed sides/]]){
    await assert.rejects(powershell(harness+`
      function Remove-CimInstance { throw 'UNSAFE_REMOVE_ATTEMPT' }
      & ${ps(path.join(scripts,'cancel-order-print-job.ps1'))} -PrinterName ${ps(printer)} -JobId 17 -ExpectedRequestId ${ps(id)} -MaximumPrintedSides ${sides}
    `),error=>{assert.match(error.stderr,expected);assert.doesNotMatch(error.stderr,/UNSAFE_REMOVE_ATTEMPT/);return true})
  }
})

test('print observer launches the bundled script with a process-only execution policy',async()=>{
  const code=ts.transpileModule(await fs.readFile('src/lib/printing/windows-job-monitor.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
    .replace(/import ['"]server-only['"];?/g,'')
    .replace("'node:child_process'",JSON.stringify('data:text/javascript;base64,'+Buffer.from(`import {promisify} from 'node:util';export function execFile(executable,args,options,callback){globalThis.__printerInvocation={executable,args,options};callback(null,JSON.stringify({requestId:${JSON.stringify(marker)},printerName:${JSON.stringify(printer)},state:'unknown'}),'')}execFile[promisify.custom]=(...args)=>new Promise((resolve,reject)=>execFile(...args,(error,stdout,stderr)=>error?reject(error):resolve({stdout,stderr})))`).toString('base64')))
    .replace("'@/lib/supabase/admin'","'data:text/javascript,export const supabaseAdmin={}'")
    .replace("'@/lib/hardware/windows-printers'","'data:text/javascript,export const scanWindowsPrinters=async()=>({printers:[]})'")
  const {observeWindowsPrint}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  await observeWindowsPrint({requestId:marker,printerName:printer,since:new Date().toISOString()})
  const {args}=globalThis.__printerInvocation
  assert.equal(args[args.indexOf('-ExecutionPolicy')+1],'Bypass')
  assert.equal(args[args.indexOf('-PrinterName')+1],printer)
  assert.ok(args.includes('-File'));assert.ok(!args.includes('-Command'))
})

test('a second PC does not overwrite another server’s printer readings',async()=>{
  const foreign=randomUUID(),local=randomUUID(),missing=randomUUID(),calls=[]
  globalThis.__monitorScope={from(table){const query={select(){return query},in(){return query},order(){return query},async limit(){return {data:table==='orders'?[]:[
    {id:foreign,printer_name:'Shared name',status:'accepted',evidence:{serverName:'OTHER-PC'},created_at:new Date().toISOString()},
    {id:missing,printer_name:'Old removed queue',status:'accepted',created_at:new Date().toISOString()},
    {id:local,printer_name:'Shared name',status:'accepted',evidence:{serverName:'JNC-PC'},created_at:new Date().toISOString()}
  ],error:null}}};return query},async rpc(name,args){calls.push({name,args});return {error:null}}}
  const url=value=>'data:text/javascript;base64,'+Buffer.from(value).toString('base64')
  const mockChild=`import {promisify} from 'node:util';export function execFile(){};execFile[promisify.custom]=async(exe,args)=>({stdout:JSON.stringify({requestId:args[args.indexOf('-RequestId')+1],printerName:args[args.indexOf('-PrinterName')+1],state:'unknown'}),stderr:''});`
  const code=ts.transpileModule(await fs.readFile('src/lib/printing/windows-job-monitor.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
    .replace(/import ['"]server-only['"];?/g,'')
    .replace("'node:child_process'",JSON.stringify(url(mockChild)))
    .replace("'@/lib/supabase/admin'",JSON.stringify(url('export const supabaseAdmin=globalThis.__monitorScope')))
    .replace("'@/lib/hardware/windows-printers'",JSON.stringify(url("export const scanWindowsPrinters=async()=>{if(globalThis.__printerScanFail)throw Error('Windows scan unavailable');return {computerName:'JNC-PC',printers:[{name:'Shared name'}]}}")))
  const monitor=await import(url(code))
  await monitor.runPrintMonitor()
  assert.deepEqual(calls.filter(call=>call.name==='observe_order_print').map(call=>call.args.p_request_id),[local])
  assert.equal(calls.find(call=>call.name==='observe_order_print').args.p_evidence.serverName,'JNC-PC')
  globalThis.__printerScanFail=true
  try{await monitor.runPrintMonitor()}finally{delete globalThis.__printerScanFail}
  assert.equal(calls.filter(call=>call.name==='observe_order_print').length,1)
})

test('native printer lookup uses literal names and does not depend on a second provider',{skip:process.platform!=='win32'},async()=>{
  const {stdout}=await powershell(`
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    function Get-Printer { @([pscustomobject]@{Name=${ps(printer)};PrinterStatus='Normal'},[pscustomobject]@{Name='JNC F';PrinterStatus='Offline'}) }
    function Get-CimInstance { throw 'Unexpected secondary provider call' }
    . ${ps(path.join(scripts,'printer-queue-lookup.ps1'))}
    $found=Get-JncInstalledPrinter ${ps(printer)}
    ConvertTo-Json -InputObject @{name=$found.Name;status=[string]$found.PrinterStatus} -Compress
  `)
  assert.deepEqual(JSON.parse(stdout),{name:printer,status:'Normal'})
})

test('the submitter retains installed queue access when PrintManagement and CIM are unavailable',{skip:process.platform!=='win32'},async t=>{
  const {stdout}=await powershell(`
    Add-Type -AssemblyName System.Drawing
    $names=@([System.Drawing.Printing.PrinterSettings]::InstalledPrinters)
    if(!$names.Count){ConvertTo-Json -InputObject @{noInstalledQueues=$true};exit 0}
    function Get-Printer { throw 'PrintManagement unavailable' }
    function Get-CimInstance { throw 'CIM unavailable' }
    . ${ps(path.join(scripts,'printer-queue-lookup.ps1'))}
    $found=Get-JncInstalledPrinter $names[0]
    ConvertTo-Json -InputObject @{expected=$names[0];name=$found.Name;source=$found.LookupSource} -Compress
  `)
  const result=JSON.parse(stdout)
  if(result.noInstalledQueues){t.skip('No installed Windows queues available for read-only fallback verification');return}
  assert.equal(result.name,result.expected);assert.equal(result.source,'InstalledPrinters')
})

test('a fast successful engine remains a submission when job telemetry is unavailable, with its process handle retained',{skip:process.platform!=='win32'},async()=>{
  const {stdout}=await powershell(`
    function Get-Service { [pscustomobject]@{Status='Running'} }
    function Get-Printer { [pscustomobject]@{Name=${ps(printer)};PrinterStatus='Normal'} }
    function Get-PrintJob { @() }
    function Get-WinEvent { throw 'Optional event log unavailable' }
    function Test-Path { $true }
    function Start-Process {
      param($FilePath,$ArgumentList,$WindowStyle,[switch]$PassThru)
      if($FilePath -ne 'mock-engine'){throw 'Unexpected engine'}
      $global:handleRetained=$false
      $fake=[pscustomobject]@{HasExited=$true}
      $fake | Add-Member ScriptProperty Handle {$global:handleRetained=$true;123}
      $fake | Add-Member ScriptProperty ExitCode {if($global:handleRetained){0}else{$null}}
      $fake | Add-Member ScriptMethod Refresh {}
      $fake | Add-Member ScriptMethod WaitForExit {}
      return $fake
    }
    & ${ps(path.join(scripts,'observe-order-print.ps1'))} -PrinterName ${ps(printer)} -RequestId ${ps(marker)} -Since ${ps(new Date().toISOString())} -Engine 'mock-engine' -DocumentPath 'synthetic.pdf' -PrintSettings 'fit,simplex,1x'
  `)
  const result=JSON.parse(stdout)
  assert.equal(result.state,'submitted');assert.equal(result.exitCode,0);assert.equal(result.jobId,undefined)
})
