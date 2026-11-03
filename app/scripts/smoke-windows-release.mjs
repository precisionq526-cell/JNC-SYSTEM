import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'

const appRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), workspace=path.dirname(appRoot)
const releaseRoot=path.join(workspace,'output',process.argv[2]||'JNC-Windows-Ready-2026-10-29','JNC-System')
const releaseApp=path.join(releaseRoot,'app'), runtime=path.join(releaseRoot,'runtime','node.exe'), entry=path.join(releaseApp,'scripts','portable-server.mjs')
const settingsFile=path.join(releaseApp,'.env.local'), port=60480, origin='http://127.0.0.1:'+port
let settings=await fs.readFile(path.join(appRoot,'.env.local'),'utf8')
function setting(key,value){const pattern=new RegExp('^'+key+'\\s*=.*$','m'),line=key+'='+JSON.stringify(value);settings=pattern.test(settings)?settings.replace(pattern,()=>line):settings+'\n'+line}
setting('KIOSK_BIND_HOST','127.0.0.1');setting('KIOSK_PORT',String(port));setting('KIOSK_DISABLE_BACKGROUND_WORKERS','1')
setting('KIOSK_LOCAL_PATH',path.join(workspace,'output','portable-smoke-data').replaceAll('\\','/'))
setting('KIOSK_RUNTIME_PATH',path.join(workspace,'output','portable-smoke-data','.runtime').replaceAll('\\','/'))
await fs.writeFile(settingsFile,settings,{flag:'wx'})
const testCwd=path.join(workspace,'tmp');await fs.mkdir(testCwd,{recursive:true})
const testEnv={...process.env,PATH:[path.dirname(runtime),path.join(process.env.SystemRoot,'System32'),path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0')].join(path.delimiter)}
let child,output='',errors=''
try{
  const check=await promisify(execFile)(runtime,[entry,'--check'],{cwd:testCwd,env:testEnv,windowsHide:true,encoding:'utf8'})
  assert.equal(JSON.parse(check.stdout).root,releaseApp)
  const started=performance.now()
  child=spawn(runtime,[entry],{cwd:testCwd,env:testEnv,windowsHide:true,stdio:['ignore','pipe','pipe']})
  child.stdout.on('data',chunk=>{output+=chunk});child.stderr.on('data',chunk=>{errors+=chunk})
  let ready=false
  for(let attempt=0;attempt<100;attempt++){
    if(child.exitCode!==null)throw new Error('Portable server stopped: '+errors.slice(-3000))
    try{const response=await fetch(origin+'/order',{signal:AbortSignal.timeout(1000)});ready=response.status===200&&(await response.text()).includes('customer-shell')}catch{}
    if(ready)break
    await new Promise(resolve=>setTimeout(resolve,300))
  }
  assert.ok(ready,'Portable server should start without system Node or a build: '+errors.slice(-2000))
  const startupMs=Math.round(performance.now()-started)
  assert.equal((await fetch(origin+'/login')).status,200)
  assert.equal((await fetch(origin+'/api/admin/print/check')).status,401,'Anonymous callers cannot inspect the server account')
  assert.equal((await fetch(origin+'/api/admin/print/automatic')).status,401,'Anonymous callers cannot inspect automatic printing')
  const auto=await fetch(origin+'/api/admin/print/automatic',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({enabled:true})})
  assert.equal(auto.status,401,'Anonymous callers cannot enable automatic printing')
  const blocked=await fetch(origin+'/api/admin/print/complete',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({orderId:'00000000-0000-4000-8000-000000000001',confirmed:true})})
  assert.equal((await blocked.json()).ok,false,'Anonymous callers cannot complete orders')
  const reopen=await fetch(origin+'/api/admin/print/reopen',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({orderId:'00000000-0000-4000-8000-000000000001',confirmed:true})})
  assert.equal((await reopen.json()).ok,false,'Anonymous callers cannot reopen completed orders')
  const print=await fetch(origin+'/api/admin/print',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'})
  assert.equal(print.status,401,'Anonymous callers cannot submit print jobs')
  assert.ok(!output.includes('Creating an optimized production build'))
  const memory=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-Process -Id '+child.pid+').WorkingSet64'],{windowsHide:true,encoding:'utf8'})
  child.kill();await new Promise(resolve=>child.once('exit',resolve))
  const launchEnv={...testEnv,JNC_TEST_LAUNCHER:path.join(releaseRoot,'Run Dashboard.bat')}
  const launch=()=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command','& $env:JNC_TEST_LAUNCHER -NoBrowser; exit $LASTEXITCODE'],{cwd:testCwd,env:launchEnv,windowsHide:true,encoding:'utf8',timeout:100000})
  const first=await launch();assert.match(first.stdout,/Dashboard is ready/)
  const firstInstance=JSON.parse(await fs.readFile(path.join(releaseRoot,'output','dashboard-instance.json'),'utf8'))
  const second=await launch();assert.match(second.stdout,/Dashboard is ready/)
  const secondInstance=JSON.parse(await fs.readFile(path.join(releaseRoot,'output','dashboard-instance.json'),'utf8'))
  assert.equal(firstInstance.pid,secondInstance.pid,'Launching twice must reuse the existing process')
  const report={startupMs,workingSetMiB:Math.round(Number(memory.stdout.trim())/1048576),login:200,customerOrder:200,anonymousPrintDenied:true,anonymousCompletionDenied:true,bundledRuntime:true,unrelatedWorkingDirectory:true,batchLauncher:true,reusedProcess:true,backgroundWorkersDisabled:true,noPhysicalPrints:true}
  await fs.writeFile(path.join(workspace,'output','windows-ready-smoke.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
}finally{
  if(child && child.exitCode===null){child.kill();await new Promise(resolve=>{child.once('exit',resolve);setTimeout(resolve,3000)})}
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(releaseRoot,'scripts','stop-dashboard.ps1')],{windowsHide:true,encoding:'utf8'}).catch(()=>{})
  await fs.unlink(settingsFile)
  for(const file of ['dashboard-instance.json','dashboard-server.log','dashboard-server-error.log']) await fs.unlink(path.join(releaseRoot,'output',file)).catch(error=>{if(error.code!=='ENOENT')throw error})
  await fs.rmdir(path.join(releaseRoot,'output')).catch(error=>{if(error.code!=='ENOENT')throw error})
}
