import { execFile } from 'node:child_process'
import { hostname } from 'node:os'
import { promisify } from 'node:util'

export type ScannedPrinterStatus = 'idle' | 'printing' | 'warming_up' | 'offline' | 'paused' | 'attention' | 'error' | 'unknown'

export interface ScannedPrinter {
  name: string
  driverName: string
  portName: string
  status: ScannedPrinterStatus
  issues: string[]
  isDefault: boolean
  isVirtual: boolean
  paperNames: string[]
  pagesPerMinute?: number | null
  supportsDuplex?: boolean | null
  supportsColor?: boolean | null
  paperSizes?: { name: string; kind: number; width: number; height: number }[]
}

export interface PrinterScanSnapshot {
  spoolerRunning?: boolean
  completionLoggingEnabled?: boolean
  completionLoggingReadable?: boolean
  printers: ScannedPrinter[]
  virtualPrinters: ScannedPrinter[]
  scannedAt: string
  computerName: string
  refreshing?: boolean
  refreshError?: string
}

const execFileAsync = promisify(execFile)

// Share one native scan across callers and keep navigation off the driver path.
export function createScanCache<T>({ load, now = Date.now, freshMs = 15_000, retryMs = 10_000 }: {
  load: () => Promise<T>; now?: () => number; freshMs?: number; retryMs?: number
}) {
  let value: T | null = null, savedAt = 0, attemptedAt = -Infinity
  let active: Promise<T> | null = null, error: string | undefined
  const refresh = (): Promise<T> => {
    if (active) return active
    attemptedAt = now()
    active = load().then(result => { value = result; savedAt = now(); error = undefined; return result })
      .catch(reason => { error = reason instanceof Error ? reason.message : 'Printer refresh failed.'; throw reason })
      .finally(() => { active = null })
    return active
  }
  return {
    async read(force = false) {
      if (force || value === null) return { value: await refresh(), refreshing: false, error: undefined }
      if (now() - savedAt >= freshMs && now() - attemptedAt >= retryMs) void refresh().catch(() => {})
      return { value, refreshing: active !== null, error }
    },
  }
}

// No per-printer driver capabilities, WMI enrichment or event-log reads on the
// status path. Disconnected network drivers can make those calls very slow.
const QUICK_SCAN = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$spoolerRunning = (Get-Service Spooler -ErrorAction SilentlyContinue).Status -eq 'Running'
try {
  $installedPrinters = @(Get-Printer -ErrorAction Stop)
  $native = $true
} catch {
  $native = $false
  try { $installedPrinters = @(Get-CimInstance -ClassName Win32_Printer -OperationTimeoutSec 5 -ErrorAction Stop) } catch {
    Add-Type -AssemblyName System.Drawing
    $installedPrinters = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { [pscustomobject]@{Name=$_} })
  }
}
$rows = @($installedPrinters | ForEach-Object {
  [pscustomobject]@{
    Name=$_.Name; DriverName=$_.DriverName; PortName=$_.PortName
    WindowsStatus=$(if($native){[string]$_.PrinterStatus}else{''})
    VirtualQueue=(!$_.DriverName -and $_.Name -in @('Microsoft Print to PDF','Microsoft XPS Document Writer','Fax','OneNote (Desktop)'))
    Default=($_.Default -eq $true); WorkOffline=($_.WorkOffline -eq $true)
    PrinterStatus=$(if(!$native){$_.PrinterStatus}else{$null})
    ExtendedPrinterStatus=$_.ExtendedPrinterStatus; DetectedErrorState=$_.DetectedErrorState
  }
})
ConvertTo-Json -InputObject @{Printers=$rows;SpoolerRunning=$spoolerRunning} -Depth 5 -Compress
`

const SELECTED_CAPABILITIES = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
$settings = New-Object System.Drawing.Printing.PrinterSettings
$settings.PrinterName = $env:JNC_CAPABILITY_PRINTER
if(!$settings.IsValid) { throw 'Printer driver is unavailable' }
$sizes = @($settings.PaperSizes | ForEach-Object { [pscustomobject]@{Name=$_.PaperName;Kind=$_.RawKind;Width=$_.Width;Height=$_.Height} })
ConvertTo-Json -InputObject @{Name=$settings.PrinterName;SupportsDuplex=$settings.CanDuplex;SupportsColor=$settings.SupportsColor;PaperSizes=$sizes;PaperNames=@($sizes | ForEach-Object {$_.Name})} -Depth 5 -Compress
`

// Fixed, read-only commands: printer names are never interpolated into a shell command.
const WINDOWS_SCAN = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try { $printerDetails = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop) } catch { $printerDetails = @() }
$spoolerRunning = (Get-Service Spooler -ErrorAction SilentlyContinue).Status -eq 'Running'
Add-Type -AssemblyName System.Drawing
try { $installedPrinters = @(Get-Printer -ErrorAction Stop);$nativePrinterScan=$true } catch {
  $installedPrinters = $printerDetails;$nativePrinterScan=$false
  if(!$installedPrinters.Count) {
    # Windows 10 Home / restricted WMI: retain installed queue names, with
    # unknown telemetry, instead of hiding every printer or inventing status.
    $installedPrinters = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { [pscustomobject]@{Name=$_} })
  }
}
$rows = @($installedPrinters | ForEach-Object {
  $installedPrinter = $_
  $details = $printerDetails | Where-Object { $_.Name -eq $installedPrinter.Name } | Select-Object -First 1
  $duplex=$null;$color=$null;$paperSizes=@()
  try {
    $settings = New-Object System.Drawing.Printing.PrinterSettings
    $settings.PrinterName = $installedPrinter.Name
    $duplex=$settings.CanDuplex;$color=$settings.SupportsColor
    $paperSizes=@($settings.PaperSizes | ForEach-Object { [pscustomobject]@{Name=$_.PaperName;Kind=$_.RawKind;Width=$_.Width;Height=$_.Height} })
  } catch { }
  [pscustomobject]@{
    Name = $installedPrinter.Name
    WindowsStatus = $(if($nativePrinterScan){[string]$installedPrinter.PrinterStatus}else{''})
    DriverName = $installedPrinter.DriverName
    VirtualQueue = (!$nativePrinterScan -and !$installedPrinter.DriverName -and $installedPrinter.Name -in @('Microsoft Print to PDF','Microsoft XPS Document Writer','Fax','OneNote (Desktop)'))
    PortName = $installedPrinter.PortName
    Default = ($details.Default -eq $true)
    WorkOffline = ($details.WorkOffline -eq $true)
    PrinterStatus = $details.PrinterStatus
    ExtendedPrinterStatus = $details.ExtendedPrinterStatus
    DetectedErrorState = $details.DetectedErrorState
    PaperNames = $(if($details.PrinterPaperNames){@($details.PrinterPaperNames)}else{@($paperSizes | ForEach-Object {$_.Name})})
    PagesPerMinute = $details.AveragePagesPerMinute
    SupportsDuplex = $duplex
    SupportsColor = $color
    PaperSizes = $paperSizes
  }
})
$completionLog = $null
try { $completionLog = Get-WinEvent -ListLog 'Microsoft-Windows-PrintService/Operational' -ErrorAction Stop } catch { }
$completionLogReadable = $false
if($completionLog -and $completionLog.IsEnabled) {
  try {
    Get-WinEvent -LogName 'Microsoft-Windows-PrintService/Operational' -MaxEvents 1 -ErrorAction Stop | Out-Null
    $completionLogReadable = $true
  } catch {
    if($_.FullyQualifiedErrorId -match 'NoMatchingEventsFound') { $completionLogReadable = $true }
  }
}
ConvertTo-Json -InputObject @{ Printers=$rows; SpoolerRunning=$spoolerRunning; CompletionLoggingEnabled=($completionLog.IsEnabled -eq $true); CompletionLoggingReadable=$completionLogReadable } -Depth 6 -Compress
`

// Microsoft Win32_Printer DetectedErrorState values.
const ERROR_STATES: Record<number, string> = {
  1: 'Other printer error', 3: 'Low paper', 4: 'No paper', 5: 'Low toner',
  6: 'No toner', 7: 'Door open', 8: 'Paper jam', 9: 'Offline',
  10: 'Service required', 11: 'Output bin full',
}
const FLAG_ISSUES: Record<string, string> = {
  error: 'Printer error', paperjam: 'Paper jam', paperout: 'No paper',
  paperproblem: 'Paper problem', offline: 'Offline', tonerlow: 'Low toner',
  notoner: 'No toner', dooropen: 'Door open', outputbinfull: 'Output bin full',
  userintervention: 'User intervention required', outofmemory: 'Printer memory full',
  notavailable: 'Not available', serverunknown: 'Print server unavailable',
  pendingdeletion: 'Printer removal pending',
}
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function parseWindowsPrinterOutput(output: string): ScannedPrinter[] {
  const parsed: unknown = JSON.parse(output.replace(/^\uFEFF/, '').trim() || '[]')
  const rows = parsed === null ? [] : Array.isArray(parsed) ? parsed : [parsed]
  const seen = new Set<string>()

  return rows.map((row): ScannedPrinter => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid Windows printer response')
    const printer = row as Record<string, unknown>
    const name = text(printer.Name)
    if (!name || seen.has(name)) throw new Error('Invalid Windows printer name')
    seen.add(name)
    const driverName = text(printer.DriverName)
    const portName = text(printer.PortName)
    const flags = text(printer.WindowsStatus).toLowerCase().replace(/[ _-]/g, '').split(',').map(flag => flag.trim())
    const has = (...values: string[]) => values.some(value => flags.includes(value))
    const errorState = typeof printer.DetectedErrorState === 'number' ? printer.DetectedErrorState : null
    const extendedStatus = typeof printer.ExtendedPrinterStatus === 'number' ? printer.ExtendedPrinterStatus : null
    const legacyStatus = typeof printer.PrinterStatus === 'number' ? printer.PrinterStatus : null
    const issues = [...new Set([
      ...(errorState !== null && ERROR_STATES[errorState] ? [ERROR_STATES[errorState]] : []),
      ...flags.flatMap(flag => FLAG_ISSUES[flag] ? [FLAG_ISSUES[flag]] : []),
    ])]

    let status: ScannedPrinterStatus = 'unknown'
    if (printer.WorkOffline === true || has('offline', 'notavailable', 'serverunknown') || errorState === 9 || extendedStatus === 7 || extendedStatus === 11 || legacyStatus === 7) {
      status = 'offline'
      if (!issues.length) issues.push('Offline')
    } else if (issues.some(issue => issue !== 'Low paper' && issue !== 'Low toner') || extendedStatus === 9) {
      status = 'error'
      if (!issues.length) issues.push('Printer error')
    } else if (has('paused') || extendedStatus === 8 || extendedStatus === 6 || legacyStatus === 6) {
      status = 'paused'
      issues.push('Printing paused')
    } else if (issues.length) {
      status = 'attention'
    } else if (has('printing', 'busy', 'processing', 'ioactive') || [4, 10, 13].includes(extendedStatus ?? 0) || legacyStatus === 4) {
      status = 'printing'
    } else if (has('warmingup', 'initializing', 'initialization') || [5, 14].includes(extendedStatus ?? 0) || legacyStatus === 5) {
      status = 'warming_up'
    } else if (has('normal', 'idle') || extendedStatus === 3 || legacyStatus === 3) {
      status = 'idle'
    }

    // Providers can disagree after reconnecting. Keep the warning, but let staff
    // try a native queue reporting normal instead of trusting stale WMI flags.
    const nativeReady = has('normal','idle','printing','busy','processing','ioactive','warmingup','initializing','initialization')
    const nativeBlocked = has('offline','notavailable','serverunknown','error','paperjam','paperout','paperproblem','paused','notoner','dooropen','userintervention','pendingdeletion')
    if (nativeReady && !nativeBlocked && ['offline','error','paused'].includes(status)) {
      status = 'unknown'
      issues.unshift('Conflicting Windows driver readings; readiness is unverified')
    }

    // Protected Windows queues can expose a generic driver and port, so also
    // recognize the exact built-in software queue names and their protected variants.
    const builtInSoftwareQueue = /^(?:OneNote(?: \(Desktop\))?|Send to OneNote(?: \d+)?|Microsoft Print to PDF|Microsoft XPS Document Writer|Adobe PDF|Fax)(?:\s+[-–—]\s+Protected)?$/i.test(name)
    const isVirtual = printer.VirtualQueue === true || /onenote|microsoft print to pdf|microsoft xps|fax|pdf|document writer/i.test(driverName)
      || /^(nul:|portprompt:|file:|shrfax:|xpsport:)/i.test(portName) || builtInSoftwareQueue

    return {
      name, driverName, portName, status, issues,
      isDefault: printer.Default === true,
      isVirtual,
      paperNames: Array.isArray(printer.PaperNames) ? printer.PaperNames.map(text).filter(Boolean) : [],
      pagesPerMinute: typeof printer.PagesPerMinute === 'number' && printer.PagesPerMinute > 0 ? printer.PagesPerMinute : null,
      supportsDuplex: typeof printer.SupportsDuplex === 'boolean' ? printer.SupportsDuplex : null,
      supportsColor: typeof printer.SupportsColor === 'boolean' ? printer.SupportsColor : null,
      paperSizes: Array.isArray(printer.PaperSizes) ? printer.PaperSizes.flatMap((paper) => {
        if (!paper || typeof paper !== 'object') return []
        const p = paper as Record<string, unknown>
        return typeof p.Kind === 'number' && typeof p.Width === 'number' && typeof p.Height === 'number'
          ? [{ name: text(p.Name), kind: p.Kind, width: p.Width, height: p.Height }] : []
      }) : [],
    }
  }).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
}

type Capabilities = Pick<ScannedPrinter, 'paperNames' | 'paperSizes' | 'supportsColor' | 'supportsDuplex' | 'pagesPerMinute' | 'isDefault'>
interface CapabilityEntry { signature: string; value: Capabilities; at: number }
interface DiscoveryState {
  cache: ReturnType<typeof createScanCache<PrinterScanSnapshot>>
  capabilities: Map<string, CapabilityEntry>
  selected: Map<string, Promise<void>>
  enrichment: Promise<void> | null
  enrichedAt: number
  enrichmentAttempt: number
  logging?: Pick<PrinterScanSnapshot, 'completionLoggingEnabled' | 'completionLoggingReadable'>
}
const shared = globalThis as typeof globalThis & { jncPrinterDiscovery?: DiscoveryState }
const signature = (printer: ScannedPrinter) => JSON.stringify([printer.driverName, printer.portName])
const capabilityValue = (printer: ScannedPrinter): Capabilities => ({ paperNames: printer.paperNames, paperSizes: printer.paperSizes,
  supportsColor: printer.supportsColor, supportsDuplex: printer.supportsDuplex, pagesPerMinute: printer.pagesPerMinute, isDefault: printer.isDefault })
const CAPABILITY_TTL = 10 * 60_000

function discovery(): DiscoveryState {
  if (shared.jncPrinterDiscovery) return shared.jncPrinterDiscovery
  const state: DiscoveryState = { capabilities: new Map(), selected: new Map(), enrichment: null, enrichedAt: 0, enrichmentAttempt: -Infinity,
    cache: createScanCache({ load: async () => {
    let stdout: string
    try {
      const result = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', QUICK_SCAN], {
        windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
      })
      stdout = result.stdout
    } catch {
      throw new Error('Could not scan printers. Check that the Windows Print Spooler is running, then try again.')
    }
    const raw = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
    const installed = parseWindowsPrinterOutput(JSON.stringify(raw.Printers ?? raw))
    const names = new Set(installed.map(printer => printer.name))
    for (const name of state.capabilities.keys()) if (!names.has(name)) state.capabilities.delete(name)
    return {
      spoolerRunning: typeof raw.SpoolerRunning === 'boolean' ? raw.SpoolerRunning : undefined,
      completionLoggingEnabled: typeof raw.CompletionLoggingEnabled === 'boolean' ? raw.CompletionLoggingEnabled : undefined,
      completionLoggingReadable: typeof raw.CompletionLoggingReadable === 'boolean' ? raw.CompletionLoggingReadable : undefined,
      printers: installed.filter(printer => !printer.isVirtual),
      virtualPrinters: installed.filter(printer => printer.isVirtual),
      scannedAt: new Date().toISOString(),
      computerName: hostname(),
    }
  } }) }
  shared.jncPrinterDiscovery = state
  return state
}

function enrich(state: DiscoveryState, snapshot: PrinterScanSnapshot) {
  const missing = snapshot.printers.some(printer => state.capabilities.get(printer.name)?.signature !== signature(printer))
  if (state.enrichment || Date.now() - state.enrichmentAttempt < 30_000 || (!missing && Date.now() - state.enrichedAt < CAPABILITY_TTL)) return
  state.enrichmentAttempt = Date.now()
  // Read slow, mostly static metadata separately. Never overwrite current
  // readiness with the older status contained in this enrichment response.
  state.enrichment = (async () => {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCAN], {
      windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
    })
    const raw = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
    for (const printer of parseWindowsPrinterOutput(JSON.stringify(raw.Printers ?? raw))) {
      state.capabilities.set(printer.name, { signature: signature(printer), value: capabilityValue(printer), at: Date.now() })
    }
    state.logging = { completionLoggingEnabled: raw.CompletionLoggingEnabled, completionLoggingReadable: raw.CompletionLoggingReadable }
    state.enrichedAt = Date.now()
  })().catch(() => { /* Names/status remain available if a driver metadata call times out. */ }).finally(() => { state.enrichment = null })
}

export async function scanWindowsPrinters({ force = false, printerName }: { force?: boolean; printerName?: string } = {}): Promise<PrinterScanSnapshot> {
  if (process.platform !== 'win32') throw new Error('Printer scanning requires the app to run on the Windows computer connected to your printers.')
  const state = discovery(), result = await state.cache.read(force), snapshot = result.value
  const selected = snapshot.printers.find(printer => printer.name === printerName)
  if (force && selected) {
    const cached = state.capabilities.get(selected.name)
    if (!cached || cached.signature !== signature(selected) || Date.now() - cached.at >= CAPABILITY_TTL) {
      if (!state.selected.has(selected.name)) state.selected.set(selected.name, (async () => {
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SELECTED_CAPABILITIES], {
          windowsHide: true, timeout: 8_000, maxBuffer: 1024 * 1024, encoding: 'utf8', env: { ...process.env, JNC_CAPABILITY_PRINTER: selected.name },
        })
        const [details] = parseWindowsPrinterOutput(stdout)
        state.capabilities.set(selected.name, { signature: signature(selected), value: { ...capabilityValue(details), isDefault: selected.isDefault }, at: Date.now() })
      })().catch(() => {}).finally(() => { state.selected.delete(selected.name) }))
      await state.selected.get(selected.name)
    }
  }
  enrich(state, snapshot)
  const apply = (printer: ScannedPrinter): ScannedPrinter => {
    const entry = state.capabilities.get(printer.name)
    return entry?.signature === signature(printer) ? { ...printer, ...entry.value } : printer
  }
  return { ...snapshot, ...state.logging, printers: snapshot.printers.map(apply), virtualPrinters: snapshot.virtualPrinters.map(apply),
    refreshing: result.refreshing || state.enrichment !== null, refreshError: result.error }
}

