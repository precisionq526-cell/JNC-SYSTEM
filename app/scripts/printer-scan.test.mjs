import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWindowsPrinterOutput } from '../src/lib/hardware/windows-printers.ts'
import { canAttemptPrint } from '../src/lib/printing/printer-readiness.ts'

test('empty discovery produces no placeholder printers', () => {
  for (const value of ['', '[]', 'null']) assert.deepEqual(parseWindowsPrinterOutput(value), [])
})
test('single printer and Unicode names survive Windows JSON output', () => {
  const [printer] = parseWindowsPrinterOutput('\uFEFF' + JSON.stringify({ Name: 'EPSON — Café', WindowsStatus: 'Normal', Default: true, PaperNames: ['A4', null] }))
  assert.equal(printer.name, 'EPSON — Café')
  assert.equal(printer.status, 'idle')
  assert.equal(printer.isDefault, true)
  assert.deepEqual(printer.paperNames, ['A4'])
})
test('missing telemetry is unknown instead of silently online', () => {
  assert.equal(parseWindowsPrinterOutput('{"Name":"Installed printer"}')[0].status, 'unknown')
})

test('fallback discovery retains physical queues and excludes identified virtual queues', () => {
  const printers=parseWindowsPrinterOutput(JSON.stringify([{Name:'EPSON [JNC] Café',WindowsStatus:'Normal'},{Name:'Microsoft Print to PDF',VirtualQueue:true}]))
  assert.deepEqual(printers.filter(printer=>!printer.isVirtual).map(printer=>printer.name),['EPSON [JNC] Café'])
})
test('offline and paper-jam telemetry take precedence over idle or printing', () => {
  const printers = parseWindowsPrinterOutput(JSON.stringify([
    { Name: 'Offline', WorkOffline: true, PrinterStatus: 3, WindowsStatus: 'Offline' },
    { Name: 'Jammed', PrinterStatus: 4, DetectedErrorState: 8, WindowsStatus: 'Printing, PaperJam' },
  ]))
  const offline = printers.find(printer => printer.name === 'Offline')
  const jammed = printers.find(printer => printer.name === 'Jammed')
  assert.equal(offline.status, 'offline')
  assert.equal(jammed.status, 'error')
  assert.deepEqual(jammed.issues, ['Paper jam'])
})

test('conflicting native idle and stale offline readings remain selectable without claiming readiness',()=>{
  for(const patch of [{WorkOffline:true},{DetectedErrorState:9},{ExtendedPrinterStatus:8}]){
    const [printer]=parseWindowsPrinterOutput(JSON.stringify({Name:'Working EPSON',WindowsStatus:'Normal',...patch}))
    assert.equal(printer.status,'unknown');assert.equal(canAttemptPrint(printer),true)
    assert.match(printer.issues.join(' '),/Conflicting/)
  }
})

test('low supplies permit submission while actual native faults remain blocked',()=>{
  const [low]=parseWindowsPrinterOutput(JSON.stringify({Name:'Low supplies',WindowsStatus:'Normal',DetectedErrorState:5}))
  assert.equal(low.status,'attention');assert.equal(canAttemptPrint(low),true)
  for(const flag of ['Offline','PaperOut','PaperJam','Paused','Error']){
    const [printer]=parseWindowsPrinterOutput(JSON.stringify({Name:'Fault',WindowsStatus:flag}))
    assert.equal(canAttemptPrint(printer),false)
  }
})
test('low supplies and stopped queues are not marked available', () => {
  const [low, stopped] = parseWindowsPrinterOutput(JSON.stringify([
    { Name: 'Low supplies', DetectedErrorState: 5, WindowsStatus: 'Normal' },
    { Name: 'Stopped', ExtendedPrinterStatus: 6, PrinterStatus: 3 },
  ]))
  assert.equal(low.status, 'attention')
  assert.equal(stopped.status, 'paused')
})
test('software drivers are separated without filtering physical printer names', () => {
  const printers = parseWindowsPrinterOutput(JSON.stringify([
    { Name: 'Epson PDF office', DriverName: 'Microsoft IPP Class Driver', PortName: 'WSD-real' },
    { Name: 'PDF output', DriverName: 'Microsoft Print To PDF', PortName: 'PORTPROMPT:' },
    { Name: 'Notes', DriverName: 'Send to Microsoft OneNote 16 Driver', PortName: 'nul:' },
  ]))
  assert.deepEqual(printers.filter(printer => !printer.isVirtual).map(printer => printer.name), ['Epson PDF office'])
})

test('protected software queues remain virtual with generic driver and port metadata', () => {
  for (const name of ['OneNote (Desktop) - Protected', 'OneNote - Protected', 'Microsoft Print to PDF - Protected', 'Microsoft XPS Document Writer', 'Adobe PDF']) {
    for (const metadata of [{}, { DriverName: 'Microsoft IPP Class Driver', PortName: 'WSD-software' }]) {
      const [printer] = parseWindowsPrinterOutput(JSON.stringify({ Name: name, WindowsStatus: 'Normal', ...metadata }))
      assert.equal(printer.isVirtual, true, name)
      assert.equal(canAttemptPrint(printer), false, name)
    }
  }
  const [physical] = parseWindowsPrinterOutput(JSON.stringify({ Name: 'EPSON office - Protected', DriverName: 'Microsoft IPP Class Driver', PortName: 'WSD-physical', WindowsStatus: 'Normal' }))
  assert.equal(physical.isVirtual, false)
  assert.equal(canAttemptPrint(physical), true)
})
test('invalid discovery output fails instead of creating phantom devices', () => {
  for (const output of ['not json', '["Printer"]', '[{}]', '{"printers":[]}', '[{"Name":"A"},{"Name":"A"}]']) {
    assert.throws(() => parseWindowsPrinterOutput(output))
  }
})

