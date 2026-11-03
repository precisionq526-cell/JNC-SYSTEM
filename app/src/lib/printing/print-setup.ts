import 'server-only'
import fs from 'node:fs/promises'
import path from 'node:path'
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export async function printEnginePath() {
  const configured = process.env.SUMATRA_PDF_PATH
  const executable = configured && await fs.access(configured).then(() => true, () => false)
    ? configured : path.join(process.cwd(), 'vendor', 'sumatra', 'SumatraPDF-3.6.1-64.exe')
  await fs.access(executable).catch(() => { throw Error('The PDF print engine is missing on ' + hostname() + '. Extract the entire ready-to-run ZIP, including app/vendor, then run Setup Dashboard.bat.') })
  return executable
}

export async function checkPrintSetup(runtimeFolder: string, printerName?: string) {
  const issues: string[] = []
  let engineAvailable = false, runtimeWritable = false
  try { await printEnginePath(); engineAvailable = true } catch (error) { issues.push((error as Error).message) }
  const probe = path.join(runtimeFolder, '.print-check-' + randomUUID())
  try {
    await fs.mkdir(runtimeFolder, { recursive: true })
    await fs.writeFile(probe, 'JNC local printing check', { flag: 'wx' }); await fs.unlink(probe)
    runtimeWritable = true
  } catch { issues.push('The print runtime folder is not writable on this PC. Run Setup Dashboard.bat and choose a writable local folder.') }
  let windows: { account?: string; spoolerRunning?: boolean; selectedPrinterInstalled?: boolean | null; selectedPrinterStatus?: string } = {}
  if (process.platform !== 'win32') issues.push('Direct printing requires a Windows shop server with the printer installed.')
  else try {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(process.cwd(), 'scripts', 'check-print-setup.ps1')]
    if (printerName) args.push('-PrinterName', printerName)
    const result = await promisify(execFile)('powershell.exe', args, { windowsHide: true, timeout: 12_000, encoding: 'utf8', maxBuffer: 256 * 1024 })
    windows = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim())
    if (windows.spoolerRunning !== true) issues.push('The Windows Print Spooler is stopped. Run Fix Printer Setup.bat on this server.')
    if (printerName && windows.selectedPrinterInstalled !== true) issues.push('The selected printer is not installed for the Windows account running this server. Add it in Windows printer settings on this PC.')
  } catch { issues.push('Windows printer access could not be checked. Run Fix Printer Setup.bat on this PC and restart the dashboard.') }
  return { computerName: hostname(), platform: process.platform, architecture: process.arch, ...windows,
    engineAvailable, runtimeWritable, issues, ready: issues.length === 0, checkedAt: new Date().toISOString() }
}
