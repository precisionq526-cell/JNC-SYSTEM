import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createRequire} from 'node:module'
import {typescriptLoader} from './lib/load-typescript.mjs'
const require=createRequire(import.meta.url),url=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64')
let auth={ok:false,error:'Unauthorized'},saves=[],checks=0,mode='automatic'
globalThis.__autoApi={get auth(){return auth},initialize(){return {enabled:mode==='automatic',mode}},save(actor,enabled){saves.push({enabled,actor});mode=enabled?'automatic':'manual';return this.initialize()},check(){checks++;return {ready:true}}}
const overrides=new Map([
  [path.resolve('src/lib/admin/require-admin.ts'),url(`export const requireAdmin=async()=>globalThis.__autoApi.auth`)],
  [path.resolve('src/lib/printing/automatic-print.ts'),url(`export const ensureAutomaticPrinting=()=>globalThis.__autoApi.initialize();export const setAutomaticPrinting=(actor,enabled)=>globalThis.__autoApi.save(actor,enabled)`)],
  [path.resolve('src/lib/sop/local-store.ts'),url(`export const runtimePath=()=>'.test-runtime'`)],
  [path.resolve('src/lib/printing/print-setup.ts'),url(`export const checkPrintSetup=async()=>globalThis.__autoApi.check()`)],
])
const load=typescriptLoader(overrides),api=await load('src/app/api/admin/print/automatic/route.ts'),check=await load('src/app/api/admin/print/check/route.ts')
const request=(body,origin='http://shop.local:3100')=>new Request('http://shop.local:3100/api/admin/print/automatic',{method:'POST',headers:{host:'shop.local:3100',origin,'content-type':'application/json'},body:JSON.stringify(body)})
test('anonymous callers cannot read setup or change automatic printing',async()=>{
  assert.equal((await api.GET()).status,401)
  assert.equal((await api.POST(request({enabled:true}))).status,401)
  assert.equal((await check.GET(new Request('http://shop.local:3100/api/admin/print/check'))).status,401)
  assert.equal(saves.length,0);assert.equal(checks,0)
})
test('only same-origin requests with a valid mode can save printing settings',async()=>{
  auth={ok:true,userId:'authenticated-admin'}
  assert.equal((await api.POST(request({mode:'manual'},'http://other.local'))).status,403)
  for(const body of [{enabled:false},{mode:'manual',actorId:'forged-actor'},{mode:'anything'},null,{mode:{toString:'manual'}}])assert.equal((await api.POST(request(body))).status,400)
  assert.equal(saves.length,0)
})

test('Automatic and Manual use the authenticated actor and status reads preserve Manual',async()=>{
  let result=await api.POST(request({mode:'manual'}))
  assert.equal(result.status,200);assert.equal((await result.json()).data.mode,'manual')
  assert.deepEqual(saves,[{enabled:false,actor:'authenticated-admin'}])
  const read=await api.GET();assert.equal((await read.json()).data.mode,'manual');assert.equal(saves.length,1)
  result=await api.POST(request({mode:'automatic'}))
  assert.equal((await result.json()).data.mode,'automatic')
  assert.deepEqual(saves[1],{enabled:true,actor:'authenticated-admin'})
  assert.equal(result.headers.get('cache-control'),'private, no-store')
})
test('setup inspection rejects malformed printer names and stays private',async()=>{
  const bad=new URL('http://shop.local:3100/api/admin/print/check');bad.searchParams.set('printerName','A'.repeat(257))
  assert.equal((await check.GET(new Request(bad))).status,400);assert.equal(checks,0)
  const response=await check.GET(new Request('http://shop.local:3100/api/admin/print/check'))
  assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal(checks,1)
})
test('print setup finds the configured engine and proves the runtime folder is writable without printing',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'jnc-print-setup-')),engine=path.join(folder,'synthetic-engine')
  await fs.writeFile(engine,'Synthetic file: never executed')
  const previous=process.env.SUMATRA_PDF_PATH;process.env.SUMATRA_PDF_PATH=engine
  t.after(async()=>{if(previous===undefined)delete process.env.SUMATRA_PDF_PATH;else process.env.SUMATRA_PDF_PATH=previous;assert.ok(path.basename(folder).startsWith('jnc-print-setup-'));await fs.rm(folder,{recursive:true,force:true})})
  const childMock=url(`import {promisify} from 'node:util';export function execFile(){};execFile[promisify.custom]=async()=>({stdout:JSON.stringify({account:'SHOP\\Staff',spoolerRunning:true,selectedPrinterInstalled:true})});`)
  // Real filesystem checks; only Windows output is synthesized.
  const ts=require('typescript')
  const source=ts.transpileModule(await fs.readFile('src/lib/printing/print-setup.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/import ['"]server-only['"];?/g,'').replace("'node:child_process'",JSON.stringify(childMock))
  const setup=await import(url(source)),runtime=path.join(folder,'runtime'),result=await setup.checkPrintSetup(runtime,'EPSON')
  assert.equal(result.engineAvailable,true);assert.equal(result.runtimeWritable,true)
  assert.deepEqual(await fs.readdir(runtime),[])
  if(process.platform==='win32'){assert.equal(result.ready,true);assert.equal(result.spoolerRunning,true)}
})
