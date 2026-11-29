import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import QRCode from 'qrcode'
import sharp from 'sharp'
import decodeQr from 'jsqr'

const require = createRequire(import.meta.url), modules = new Map()
const runtime = await fs.mkdtemp(path.join(os.tmpdir(),'jnc-checkout-'))
const prior = Object.fromEntries(['KIOSK_RUNTIME_PATH','SMTP_USER','SMTP_PASS'].map(key=>[key,process.env[key]]))
process.env.KIOSK_RUNTIME_PATH = runtime
process.env.SMTP_USER = 'sender@example.test'; process.env.SMTP_PASS = 'synthetic-test-credential'
const state = { admin:false, orders:[], sent:[], failure:null, sendGate:null, discoveryCalls:0, cloud:false, afterResponse:[], cloudSends:[] }
globalThis.__checkoutMail = state
globalThis.__checkoutCloud = { from() {
  let id, since, dateField='ticket_released_at', status
  const result=()=>({data:state.orders.filter(order=>(!id||order.id===id)&&(!status||order.status===status)&&(!since||Date.parse(order[dateField])>=Date.parse(since))),error:null})
  const query={select(){return query},eq(key,value){if(key==='id')id=value;if(key==='status')status=value;return query},gte(key,value){since=value;dateField=key;state.discoveryCalls++;return query},order(){return query},limit(){return query},abortSignal(){return query},
    async maybeSingle(){return {data:result().data[0]??null,error:null}},then(resolve,reject){return Promise.resolve(result()).then(resolve,reject)}}
  return query
} }
const url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const overrides=new Map([
  [path.resolve('src/lib/supabase/admin.ts'),url('export const supabaseAdmin=globalThis.__checkoutCloud;')],
  [path.resolve('src/lib/admin/require-admin.ts'),url('export async function requireAdmin(){return globalThis.__checkoutMail.admin?{ok:true,userId:"test-admin"}:{ok:false,error:"Unauthorized"}}')],
  [path.resolve('src/lib/server/deployment.ts'),url('export const isCloudDeployment=()=>globalThis.__checkoutMail.cloud; export const sharedOrdersEnabled=isCloudDeployment')],
  [path.resolve('src/lib/server/cloud-ticket-email.ts'),url('export async function runCloudTicketEmails(id){globalThis.__checkoutMail.cloudSends.push(id)}; export const cloudTicketEmailSummary=async()=>({queued:0,sent:0,failed:0}); export const retryCloudTicketEmails=async()=>{}')],
])
async function moduleUrl(file) {
  const resolved=path.resolve(file)
  if(overrides.has(resolved))return overrides.get(resolved)
  if(modules.has(resolved))return modules.get(resolved)
  let code=ts.transpileModule(await fs.readFile(resolved,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/import ['"]server-only['"];?/g,'')
  for(const match of [...code.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)]) {
    const spec=match[2];if(spec.startsWith('node:'))continue
    let replacement
    if(spec==='next/server')replacement=url('export const after=callback=>globalThis.__checkoutMail.afterResponse.push(callback)')
    else if(spec==='nodemailer')replacement=url(`export default {createTransport(){return {close(){},async sendMail(message){const state=globalThis.__checkoutMail;if(state.sendGate)await state.sendGate;if(state.failure)throw state.failure;state.sent.push(message);return {accepted:[message.to],messageId:'test-accepted'}}}}};`)
    else if(spec.startsWith('@/')||spec.startsWith('.')){let target=spec.startsWith('@/')?path.resolve('src',spec.slice(2)):path.resolve(path.dirname(resolved),spec);if(!path.extname(target))target+='.ts';replacement=await moduleUrl(target)}
    else replacement=pathToFileURL(require.resolve(spec)).href
    code=code.replaceAll(match[1]+spec+match[1],JSON.stringify(replacement))
  }
  const result=url(code);modules.set(resolved,result);return result
}
const load=async file=>import(await moduleUrl(file))
const contact=await load('src/lib/kiosk/contact.ts')
const wallets=await load('src/lib/server/wallet-settings.ts')
const walletRules=await load('src/lib/kiosk/wallet-settings.ts')
const walletActions=await load('src/lib/actions/wallet-settings.ts')
const mail=await load('src/lib/server/ticket-email.ts')
const {canEmailTicket,ticketEmailContent,canEmailReady,readyEmailContent}=await load('src/lib/kiosk/ticket-email.ts')
const {canEmailReceived,receivedEmailContent}=await load('src/lib/kiosk/ticket-email.ts')
const {readPickupToken}=await load('src/lib/sop/pickup-token.ts')
const {cachedValue,cacheValue}=await load('src/lib/sop/local-store.ts')
after(async()=>{
  globalThis.sopDatabase?.close();delete globalThis.sopDatabase
  for(const[key,value]of Object.entries(prior)){if(value===undefined)delete process.env[key];else process.env[key]=value}
  const relative=path.relative(path.resolve(os.tmpdir()),path.resolve(runtime))
  assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)&&path.basename(runtime).startsWith('jnc-checkout-'))
  await fs.rm(runtime,{recursive:true,force:true})
})
const approved=()=>({id:randomUUID(),source:'online',customer_email:'customer@example.test',customer_name:'Customer <script>',order_number:'ORD-20261026-001',ticket_released_at:new Date(Date.now()+1000).toISOString(),status:'pending',is_paid:true,payment_method:'gcash',student_status:'none',service_options:{}})

test('cloud placement wakes durable mail after the response even before payment approval and without a customer page',async()=>{
  const order={...approved(),is_paid:false,ticket_released_at:null,created_at:new Date().toISOString()}
  state.cloud=true
  try {
    mail.queueReleasedTicket(order)
    assert.equal(state.afterResponse.length,1)
    assert.equal(state.cloudSends.length,0,'SMTP must not block the order response')
    await state.afterResponse.shift()()
    assert.deepEqual(state.cloudSends,[order.id])
  } finally { state.cloud=false }
})

test('staff completion wakes shared pickup email by ID after the response without a second order lookup',async()=>{
  const id = randomUUID()
  state.cloud = true
  state.cloudSends.length = 0
  try {
    await mail.queueOrderReady(id)
    assert.equal(state.afterResponse.length,1)
    assert.deepEqual(state.cloudSends,[])
    await state.afterResponse.shift()()
    assert.deepEqual(state.cloudSends,[id])
  } finally { state.cloud = false }
})

test('online contact details are required and email recipients cannot inject additional addresses',()=>{
  assert.match(contact.contactError('online','','',''),/full name/)
  assert.match(contact.contactError('online','Customer','',''),/email/)
  assert.match(contact.contactError('online','Customer','customer@example.test',''),/contact number/)
  assert.equal(contact.contactError('online','Customer','customer@example.test','+63 912 345 6789'),null)
  assert.equal(contact.contactError('kiosk'),null)
  for(const address of ['a,b@example.test','a@example.test\r\nBcc:other@example.test','<a@example.test>'])assert.equal(contact.validContactEmail(address),false)
})
test('the supplied GCash number is available initially and a wallet accepts number or QR',()=>{
  assert.equal(walletRules.INITIAL_GCASH.number,'09944696323')
  assert.equal(walletRules.walletSettingError({method:'gcash',name:'Shop',number:'',enabled:true}), 'Enabled wallets need an account name and a number or QR image.')
  assert.equal(walletRules.walletSettingError({method:'gcash',name:'Shop',number:'',enabled:true,qrImage:'data:image/png;base64,aGVsbG8='}),null)
})
test('only admins can save wallets and updated names, numbers and QR images persist',async()=>{
  const form=new FormData();form.set('accounts',JSON.stringify([{method:'gcash',name:'Test shop',number:'0912 345 6789',enabled:true},{method:'maya',name:'',number:'',enabled:false}]))
  const png=await QRCode.toBuffer('SYNTHETIC-WALLET-QR')
  form.set('gcash-qr',new File([png],'wallet.png',{type:'image/png'}))
  state.admin=false;assert.equal((await walletActions.saveWalletSettingsAction(form)).ok,false)
  state.admin=true;const saved=await walletActions.saveWalletSettingsAction(form);assert.equal(saved.ok,true)
  assert.equal(wallets.configuredWalletAccounts()[0].name,'Test shop');assert.equal(wallets.configuredWalletAccounts()[0].number,'09123456789')
  assert.ok(wallets.configuredWalletAccounts()[0].qrImage.startsWith('data:image/png;base64,'))
  globalThis.sopDatabase.close();delete globalThis.sopDatabase
  assert.equal(wallets.loadWalletSettings().accounts[0].name,'Test shop')
  form.set('gcash-qr',new File(['fake'],'fake.png',{type:'image/png'}));assert.equal((await walletActions.saveWalletSettingsAction(form)).ok,false)
  assert.equal(wallets.loadWalletSettings().accounts[0].name,'Test shop')
})
test('cash tickets email immediately without payment; wallet and scheduled cash still require approval',()=>{
  const order=approved(),since=new Date(Date.now()-1000).toISOString()
  assert.equal(canEmailTicket(order,since),true)
  for(const patch of [{is_paid:false},{student_status:'pending'},{student_status:'rejected'},{ticket_released_at:null},{status:'cancelled'},{source:'kiosk'},{customer_email:null},{ticket_released_at:'2020-01-01T00:00:00Z'}])assert.equal(canEmailTicket({...order,...patch},since),false)
  const cash={...order,payment_method:'cash',is_paid:false}
  assert.equal(canEmailTicket(cash,since),true)
  assert.equal(canEmailTicket({...cash,service_options:{'Transaction Type':'schedule'}},since),false)
  assert.equal(canEmailTicket({...cash,student_status:'pending'},since),false)
  assert.equal(canEmailTicket({...cash,payment_method:'maya'},since),false)
  assert.match(ticketEmailContent(cash).text,/payment is due at pickup/)
  assert.doesNotMatch(ticketEmailContent(cash).text,/payment is confirmed|Payment received/)
  const content=ticketEmailContent(order);assert.match(content.html,/&lt;script&gt;/);assert.doesNotMatch(content.html,/<script>/)
})

const waitFor = async predicate => {
  const deadline=Date.now()+3000
  while(!predicate()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5))
  assert.ok(predicate(),'Immediate background delivery did not finish')
}

test('server enqueue starts SMTP without a timer or discovery scan, including another order during a send',async()=>{
  const first={...approved(),payment_method:'cash',is_paid:false},second=approved()
  state.orders=[first,second];state.sent=[]
  let release
  state.sendGate=new Promise(resolve=>{release=resolve})
  const scans=state.discoveryCalls
  await mail.queueOrderTicket(first.id)
  await waitFor(()=>mail.ticketEmailState(first.id)?.status==='sending')
  await mail.queueOrderTicket(second.id)
  assert.equal(mail.ticketEmailState(second.id).status,'queued')
  state.sendGate=null;release()
  await waitFor(()=>state.sent.length===2)
  assert.equal(state.discoveryCalls,scans)
  assert.match(state.sent.find(message=>message.text.includes(first.order_number)).text,/pickup/)
  await mail.queueOrderTicket(first.id);await mail.queueOrderTicket(second.id)
  await mail.runTicketEmailWorker({discover:false})
  assert.equal(state.sent.length,2)
})
test('an approved ticket sends exactly once with a valid signed pickup QR',async()=>{
  const order=approved();state.orders=[order];state.sent=[]
  mail.queueReleasedTicket(order)
  await Promise.all([mail.runTicketEmailWorker(),mail.runTicketEmailWorker()])
  assert.equal(state.sent.length,1);assert.equal(mail.ticketEmailState(order.id).status,'sent')
  const pixels=await sharp(state.sent[0].attachments[0].content).ensureAlpha().raw().toBuffer({resolveWithObject:true})
  const qr=decodeQr(new Uint8ClampedArray(pixels.data),pixels.info.width,pixels.info.height)
  assert.equal(readPickupToken(qr.data),order.id)
  await mail.runTicketEmailWorker();assert.equal(state.sent.length,1)
  globalThis.sopDatabase.close();delete globalThis.sopDatabase
  assert.equal(mail.ticketEmailState(order.id).status,'sent')
})
test('missing sender setup queues emails and failed or ambiguous sends are never reported as sent',async()=>{
  const order=approved();state.orders=[order];state.sent=[];process.env.SMTP_PASS=''
  mail.queueReleasedTicket(order);await mail.runTicketEmailWorker();assert.equal(mail.ticketEmailState(order.id).status,'queued');assert.equal(state.sent.length,0)
  process.env.SMTP_PASS='synthetic-test-credential';state.failure={command:'AUTH PLAIN',code:'EAUTH'}
  await mail.runTicketEmailWorker();assert.equal(mail.ticketEmailState(order.id).status,'failed')
  const job=cachedValue('ticket-email:'+order.id).value
  cacheValue('ticket-email:'+order.id,{...job,status:'queued',nextAttemptAt:new Date().toISOString()});state.failure=new Error('Connection interrupted after data')
  await mail.runTicketEmailWorker();assert.equal(mail.ticketEmailState(order.id).status,'review');assert.equal(state.sent.length,0)
  state.failure=null;await mail.runTicketEmailWorker();assert.equal(state.sent.length,0)
})

test('a held queued ticket resumes after approval, while sent and uncertain jobs stay deduplicated',async()=>{
  const order=approved();state.orders=[order];state.sent=[];process.env.SMTP_PASS=''
  mail.queueReleasedTicket(order);await mail.runTicketEmailWorker({discover:false})
  order.student_status='pending';process.env.SMTP_PASS='synthetic-test-credential'
  await mail.runTicketEmailWorker({discover:false})
  assert.equal(mail.ticketEmailState(order.id).status,'cancelled');assert.equal(state.sent.length,0)
  order.student_status='approved';await mail.queueOrderTicket(order.id)
  await waitFor(()=>mail.ticketEmailState(order.id).status==='sent')
  await mail.queueOrderTicket(order.id);await mail.runTicketEmailWorker({discover:false})
  assert.equal(state.sent.length,1)
  const job=mail.ticketEmailState(order.id)
  cacheValue('ticket-email:'+order.id,{...job,status:'review'})
  await mail.queueOrderTicket(order.id);await mail.runTicketEmailWorker({discover:false})
  assert.equal(mail.ticketEmailState(order.id).status,'review');assert.equal(state.sent.length,1)
})

test('only completed output creates a ready email, with honest payment wording and escaped contacts',()=>{
  const order={...approved(),status:'completed',completed_at:new Date(Date.now()+1000).toISOString()},since=new Date(Date.now()-1000).toISOString()
  assert.equal(canEmailReady(order,since),true)
  for(const status of ['pending','queued','processing','finishing','collected','cancelled','failed'])assert.equal(canEmailReady({...order,status},since),false)
  for(const patch of [{completed_at:null},{completed_at:'2020-01-01T00:00:00Z'},{customer_email:null},{student_status:'pending'},{is_paid:false}])assert.equal(canEmailReady({...order,...patch},since),false)
  const cash={...order,is_paid:false,payment_method:'cash'}
  assert.equal(canEmailReady(cash,since),true)
  assert.equal(canEmailReady({...cash,service_options:{'Transaction Type':'schedule'}},since),false)
  assert.match(readyEmailContent(cash).text,/Cash payment is due at pickup/)
  assert.doesNotMatch(readyEmailContent(cash).text,/Payment received/)
  assert.match(readyEmailContent(order).html,/&lt;script&gt;/)
  assert.doesNotMatch(readyEmailContent(order).html,/<script>/)
})

test('staff completion wakes finished email immediately without customer polling and deduplicates completion retries',async()=>{
  const order={...approved(),status:'completed',completed_at:new Date(Date.now()+1000).toISOString()}
  state.orders=[order];state.sent=[]
  const scans=state.discoveryCalls
  await mail.queueOrderReady(order.id)
  await waitFor(()=>mail.readyEmailState(order.id)?.status==='sent')
  assert.equal(state.discoveryCalls,scans)
  assert.equal(state.sent.length,1);assert.match(state.sent[0].subject,/order is finished/)
  assert.match(state.sent[0].text,/printing and selected finishing work are complete/)
  assert.match(state.sent[0].messageId,/<jnc-ready-/)
  assert.equal(state.sent[0].attachments.length,1)
  await mail.queueOrderReady(order.id);await mail.runTicketEmailWorker({discover:false})
  assert.equal(state.sent.length,1)
  globalThis.sopDatabase.close();delete globalThis.sopDatabase
  assert.equal(mail.readyEmailState(order.id).status,'sent')
})

test('missed completion notifications recover from the database; existing completed history is excluded',async()=>{
  const fresh={...approved(),status:'completed',completed_at:new Date(Date.now()+1000).toISOString()}
  const old={...approved(),status:'completed',completed_at:'2020-01-01T00:00:00Z'}
  state.orders=[fresh,old];state.sent=[]
  await mail.runTicketEmailWorker()
  await waitFor(()=>mail.readyEmailState(fresh.id)?.status==='sent')
  assert.equal(state.sent.filter(message=>message.messageId.startsWith('<jnc-ready-')).length,1)
  assert.equal(mail.readyEmailState(old.id),null)
})

test('a queued ready email is withheld if the order is reopened and safe failures retain persistent retry state',async()=>{
  const order={...approved(),status:'completed',completed_at:new Date(Date.now()+1000).toISOString()}
  state.orders=[order];state.sent=[];process.env.SMTP_PASS=''
  await mail.queueOrderReady(order.id);await mail.runTicketEmailWorker({discover:false})
  assert.equal(mail.readyEmailState(order.id).status,'queued')
  order.status='processing';process.env.SMTP_PASS='synthetic-test-credential'
  await mail.runTicketEmailWorker({discover:false})
  assert.equal(mail.readyEmailState(order.id).status,'cancelled');assert.equal(state.sent.length,0)
  order.status='completed';order.completed_at=new Date(Date.now()+2000).toISOString();state.failure={command:'AUTH PLAIN',code:'EAUTH'}
  await mail.queueOrderReady(order.id)
  await waitFor(()=>mail.readyEmailState(order.id).status==='failed')
  assert.equal(state.sent.length,0)
  state.failure=null;mail.retryTicketEmails()
  await waitFor(()=>mail.readyEmailState(order.id).status==='sent')
  assert.equal(state.sent.length,1)
})

test('cash pickup and approved-wallet flows each produce one placement email and one finished email in order',async()=>{
  for(const method of ['cash','gcash']) {
    const order={...approved(),payment_method:method,is_paid:false}
    state.orders=[order];state.sent=[]
    if(method==='gcash') {
      await mail.queueOrderTicket(order.id);await mail.runTicketEmailWorker({discover:false})
      assert.equal(mail.ticketEmailState(order.id),null);assert.equal(state.sent.length,0)
      order.is_paid=true
    }
    await mail.queueOrderTicket(order.id)
    await waitFor(()=>mail.ticketEmailState(order.id)?.status==='sent')
    assert.equal(state.sent.length,1);assert.match(state.sent[0].subject,/pickup ticket/)
    order.status='processing';await mail.queueOrderReady(order.id)
    assert.equal(mail.readyEmailState(order.id),null)
    order.status='completed';order.completed_at=new Date(Date.now()+1000).toISOString()
    await mail.queueOrderReady(order.id)
    await waitFor(()=>mail.readyEmailState(order.id)?.status==='sent')
    assert.equal(state.sent.length,2);assert.match(state.sent[1].subject,/order is finished/)
    assert.notEqual(state.sent[0].messageId,state.sent[1].messageId)
    assert.match(state.sent[1].text,method==='cash'?/Cash payment is due at pickup/:/Payment received/)
    await mail.queueOrderTicket(order.id);await mail.queueOrderReady(order.id);await mail.runTicketEmailWorker({discover:false})
    assert.equal(state.sent.length,2)
  }
})

test('new cash, wallet, scheduled and kiosk requests receive one acknowledgement before any required approval',async()=>{
  for(const [method,transaction,source] of [['cash','walk-in','online'],['gcash','walk-in','online'],['cash','schedule','online'],['cash','walk-in','kiosk']]){
    const order={...approved(),source,created_at:new Date(Date.now()+1000).toISOString(),payment_method:method,is_paid:false,service_options:{'Transaction Type':transaction}}
    state.orders=[order];state.sent=[];state.failure=null
    const scans=state.discoveryCalls
    mail.queueReleasedTicket(order)
    await waitFor(()=>mail.receivedEmailState(order.id)?.status==='sent')
    assert.equal(state.discoveryCalls,scans)
    const receipt=state.sent.find(message=>message.messageId==='<jnc-received-'+order.id+'@jnc.local>')
    assert.ok(receipt);assert.match(receipt.subject,/Order received/);assert.equal(receipt.attachments.length,0)
    if(method!=='cash'||transaction==='schedule'){
      assert.equal(mail.ticketEmailState(order.id),null)
      assert.ok(!receipt.text.includes(order.order_number));assert.match(receipt.text,/awaiting staff verification/)
    }
    mail.queueReleasedTicket(order);await mail.runTicketEmailWorker({discover:false})
    assert.equal(state.sent.filter(message=>message.messageId===receipt.messageId).length,1)
  }
})

test('receipt recovery survives restart, excludes old orders and escapes customer text',async()=>{
  const order={...approved(),created_at:new Date(Date.now()+1000).toISOString(),payment_method:'gcash',is_paid:false}
  const since=new Date(Date.now()-1000).toISOString()
  assert.equal(canEmailReceived(order,since),true)
  assert.equal(canEmailReceived({...order,created_at:'2020-01-01T00:00:00Z'},since),false)
  assert.equal(canEmailReceived({...order,customer_email:null},since),false)
  assert.doesNotMatch(receivedEmailContent(order).html,/<script>/);assert.match(receivedEmailContent(order).html,/&lt;script&gt;/)
  state.orders=[order];state.sent=[];process.env.SMTP_PASS=''
  mail.queueReleasedTicket(order);await mail.runTicketEmailWorker({discover:false})
  assert.equal(mail.receivedEmailState(order.id).status,'queued')
  globalThis.sopDatabase.close();delete globalThis.sopDatabase
  process.env.SMTP_PASS='synthetic-test-credential'
  await mail.runTicketEmailWorker({discover:false})
  assert.equal(mail.receivedEmailState(order.id).status,'sent')
  assert.equal(state.sent.filter(message=>message.messageId.startsWith('<jnc-received-')).length,1)
})
