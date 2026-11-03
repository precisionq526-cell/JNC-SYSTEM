import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import ts from 'typescript'
import { createScanCache } from '../src/lib/hardware/windows-printers.ts'
import { createPrinterStore } from '../src/lib/admin/printer-store.ts'

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const snapshot = name => ({ printers: [{ name, status: 'idle' }], virtualPrinters: [], computerName: 'SHOP-PC', scannedAt: '2026-10-29T08:00:00Z' })

test('simultaneous cold reads share one native scan; cached navigation never waits for a new scan', async () => {
  let now = 0, calls = 0, next = deferred()
  const cache = createScanCache({ now: () => now, load: () => { calls++; return next.promise } })
  const first = cache.read(), second = cache.read()
  assert.equal(calls, 1)
  next.resolve(snapshot('EPSON'))
  assert.deepEqual((await first).value, (await second).value)
  now = 16_000; next = deferred()
  const cached = await cache.read()
  assert.equal(cached.value.printers[0].name, 'EPSON'); assert.equal(cached.refreshing, true)
  assert.equal(calls, 2)
  for (let i = 0; i < 20; i++) assert.equal((await cache.read()).value, cached.value)
  assert.equal(calls, 2)
  // Printing/explicit Refresh must wait for the live scan and see a removal.
  const fresh = cache.read(true)
  next.resolve(snapshot('Replacement'))
  assert.equal((await fresh).value.printers[0].name, 'Replacement')
})

test('failed refresh retains the last observation, reports its age/error, and backs off; forced printing fails closed', async () => {
  let now = 0, calls = 0, fail = false
  const cache = createScanCache({ now: () => now, load: async () => { calls++; if (fail) throw Error('Spooler unavailable'); return snapshot('EPSON') } })
  await cache.read(); fail = true; now = 16_000
  await cache.read(); await new Promise(resolve => setImmediate(resolve))
  const failed = await cache.read()
  assert.equal(failed.value.scannedAt, '2026-10-29T08:00:00Z')
  assert.match(failed.error, /Spooler unavailable/); assert.equal(calls, 2)
  await assert.rejects(cache.read(true), /Spooler unavailable/)
})

test('the shared browser list survives page remounts and coalesces simultaneous panels without order-update subscriptions', async () => {
  let now = 0, calls = 0, next = deferred()
  const store = createPrinterStore(() => { calls++; return next.promise }, () => now)
  const unsubscribe = store.subscribe(() => {})
  const first = store.refresh(), second = store.refresh()
  assert.equal(calls, 1)
  next.resolve({ ok: true, data: snapshot('EPSON') }); await Promise.all([first, second])
  unsubscribe()
  const remount = store.subscribe(() => {})
  for (let i = 0; i < 15; i++) await store.refresh()
  assert.equal(calls, 1); assert.equal(store.getSnapshot().data.printers[0].name, 'EPSON')
  now = 31_000; next = deferred()
  const pending = store.refresh()
  assert.equal(store.getSnapshot().loading, false)
  assert.equal(store.getSnapshot().data.printers[0].name, 'EPSON')
  next.resolve({ ok: true, data: snapshot('Replacement') }); await pending
  assert.equal(calls, 2); assert.equal(store.getSnapshot().data.printers[0].name, 'Replacement')
  remount()
})

test('Refresh now bypasses the browser cooldown and failed/authenticated reads cannot invent readiness', async () => {
  const forces = []; let result = { ok: true, data: snapshot('EPSON') }
  const store = createPrinterStore(async force => { forces.push(force); return result })
  await store.refresh()
  result = { ok: false, error: 'Network unavailable' }
  await store.refresh(true)
  assert.deepEqual(forces, [false, true])
  assert.equal(store.getSnapshot().data.printers[0].name, 'EPSON')
  assert.match(store.getSnapshot().error, /Network unavailable/)
  result = { ok: false, error: 'Unauthorized' }; await store.refresh(true)
  assert.equal(store.getSnapshot().data, null)
})

test('slow driver enrichment never blocks names or overwrites live offline status, and printing refreshes only the selected capabilities', { skip: process.platform !== 'win32' }, async () => {
  const counts = { status: 0, enrichment: 0, selected: 0 }, metadata = deferred()
  let status = 'Normal', fail = false
  globalThis.__printerDiscoveryExecute = async (_command, args, options) => {
    const command = args.at(-1)
    if (command.includes('$env:JNC_CAPABILITY_PRINTER')) {
      counts.selected++
      assert.equal(options.env.JNC_CAPABILITY_PRINTER, 'EPSON')
      return { stdout: JSON.stringify({ Name: 'EPSON', SupportsDuplex: false, SupportsColor: true, PaperNames: ['A4'] }) }
    }
    if (command.includes('Get-WinEvent')) { counts.enrichment++; return metadata.promise }
    counts.status++
    if (fail) throw Error('No spooler')
    return { stdout: JSON.stringify({ Printers: [{ Name: 'EPSON', DriverName: 'Epson driver', PortName: 'USB001', WindowsStatus: status }], SpoolerRunning: true }) }
  }
  const source = ts.transpileModule(await fs.readFile('src/lib/hardware/windows-printers.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace('const execFileAsync = promisify(execFile);', 'const execFileAsync = globalThis.__printerDiscoveryExecute;')
    .replaceAll('jncPrinterDiscovery', 'jncPrinterPerformanceFixture')
  const { scanWindowsPrinters } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  try {
    const cold = await scanWindowsPrinters()
    assert.equal(cold.printers[0].name, 'EPSON'); assert.equal(cold.refreshing, true)
    for (let i = 0; i < 20; i++) await scanWindowsPrinters()
    assert.deepEqual(counts, { status: 1, enrichment: 1, selected: 0 })
    status = 'Offline'
    const beforePrint = await scanWindowsPrinters({ force: true, printerName: 'EPSON' })
    assert.equal(beforePrint.printers[0].status, 'offline')
    assert.equal(beforePrint.printers[0].supportsColor, true)
    assert.equal(counts.selected, 1)
    metadata.resolve({ stdout: JSON.stringify({ Printers: [{ Name: 'EPSON', DriverName: 'Epson driver', PortName: 'USB001', WindowsStatus: 'Normal', SupportsDuplex: false, SupportsColor: true }] }) })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal((await scanWindowsPrinters()).printers[0].status, 'offline')
    await scanWindowsPrinters({ force: true, printerName: 'EPSON' })
    assert.equal(counts.selected, 1, 'Static capabilities must be reused between jobs')
    fail = true
    await assert.rejects(scanWindowsPrinters({ force: true, printerName: 'EPSON' }), /Could not scan printers/)
  } finally {
    delete globalThis.__printerDiscoveryExecute
    delete globalThis.jncPrinterPerformanceFixture
  }
})

test('the fast Windows path avoids slow capability, WMI and completion-log reads when native queues are available', { skip: process.platform !== 'win32' }, async () => {
  const source = await fs.readFile('src/lib/hardware/windows-printers.ts', 'utf8')
  const script = source.match(/const QUICK_SCAN = `([\s\S]*?)`/)[1]
  const harness = `
    function Get-Service { [pscustomobject]@{Status='Running'} }
    function Get-Printer { [pscustomobject]@{Name='EPSON [Shop] Café';DriverName='EPSON L3250';PortName='USB001';PrinterStatus='Normal'} }
    function Get-CimInstance { throw 'Slow WMI must not run' }
    function Add-Type { throw 'Slow capability driver must not run' }
    function Get-WinEvent { throw 'Event log must not run' }
  `
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', harness + script], { windowsHide: true, timeout: 10_000, encoding: 'utf8' })
  const raw = JSON.parse(stdout.replace(/^\uFEFF/, ''))
  assert.equal(raw.Printers[0].Name, 'EPSON [Shop] Café')
  assert.equal(raw.Printers[0].WindowsStatus, 'Normal'); assert.equal(raw.SpoolerRunning, true)
})
