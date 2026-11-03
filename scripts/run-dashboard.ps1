param(
    [switch]$NoBrowser,
    [ValidateRange(10, 3600)][int]$StartupTimeoutSeconds = 900
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

$workspaceDirectory = Split-Path -Parent $PSScriptRoot
$appDirectory = Join-Path $workspaceDirectory 'app'
$logDirectory = Join-Path $workspaceDirectory 'output'
$startupMutex = $null
$ownsMutex = $false
$dashboardExitCode = 0

function Test-DashboardReady([string]$Url) {
    try {
        $page = Invoke-WebRequest -Uri $Url -TimeoutSec 3 -UseBasicParsing
        return $page.StatusCode -eq 200 -and $page.Content.Contains('customer-shell')
    } catch { return $false }
}

function Read-DashboardInstance([string]$Path) {
    try { return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { return $null }
}

function Get-DashboardProcess($Instance, [string]$Root) {
    if (-not $Instance -or $Instance.root -ne $Root -or -not $Instance.pid -or -not $Instance.processStartedAt) { return $null }
    try {
        $running = Get-Process -Id ([int]$Instance.pid) -ErrorAction Stop
        $recordedStart = [DateTime]::Parse($Instance.processStartedAt).ToUniversalTime()
        # A stale PID file must not identify an unrelated process after a restart.
        if ([Math]::Abs(($running.StartTime.ToUniversalTime() - $recordedStart).TotalSeconds) -gt 5) { return $null }
        return $running
    } catch { return $null }
}

try {
    if (-not (Test-Path -LiteralPath (Join-Path $appDirectory 'package.json'))) {
        throw "Dashboard app not found at $appDirectory. Extract the entire ZIP before starting it."
    }
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCommand) { throw 'Node.js was not found. Install Node.js 24.18 or newer within Node 24, then reopen the launcher.' }
    $nodeExecutable = $nodeCommand.Source
    $checkScript = Join-Path $appDirectory 'scripts\start-production.mjs'
    $checkOutput = & $nodeExecutable $checkScript --check 2>&1
    if ($LASTEXITCODE -ne 0) { throw (($checkOutput | ForEach-Object { $_.ToString() }) -join [Environment]::NewLine) }
    $startup = ($checkOutput -join [Environment]::NewLine) | ConvertFrom-Json
    $appDirectory = $startup.root
    $workspaceDirectory = Split-Path -Parent $appDirectory
    $logDirectory = Join-Path $workspaceDirectory 'output'

    $sha = [Security.Cryptography.SHA256]::Create()
    try { $mutexKey = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($appDirectory.ToLowerInvariant() + ':' + $startup.port))).Replace('-', '') }
    finally { $sha.Dispose() }
    $startupMutex = New-Object Threading.Mutex($false, ('Local\JNC-Dashboard-' + $mutexKey))
    try { $ownsMutex = $startupMutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) {
        Write-Host 'Dashboard startup is already in progress. Follow the first launcher window or the output logs.'
        return
    }

    $instance = Read-DashboardInstance $startup.instancePath
    $serverProcess = Get-DashboardProcess $instance $startup.root
    $sameConfiguration = $serverProcess -and $instance.host -eq $startup.host -and $instance.port -eq $startup.port -and $instance.fingerprint -eq $startup.fingerprint
    $ready = Test-DashboardReady $startup.healthUrl
    if ($ready -and -not $sameConfiguration) {
        throw ('A dashboard is already using port ' + $startup.port + ', but it is not the current code/settings from this folder. Stop the earlier dashboard server, then run this launcher again.')
    }
    if (-not $ready -and $serverProcess -and -not $sameConfiguration) {
        throw 'An earlier startup from this folder is still running with different code/settings. Wait for it or stop that server before launching again.'
    }

    if (-not $ready -and -not $serverProcess) {
        $bindingAddress = if ($startup.host -eq '0.0.0.0') { [Net.IPAddress]::Any } elseif ($startup.host -eq '::') { [Net.IPAddress]::IPv6Any } else { [Net.Dns]::GetHostAddresses($startup.host) | Select-Object -First 1 }
        $portProbe = [Net.Sockets.TcpListener]::new($bindingAddress, [int]$startup.port)
        try {
            $portProbe.ExclusiveAddressUse = $true
            $portProbe.Start()
        } catch {
            throw ('Cannot listen on ' + $startup.host + ':' + $startup.port + '. Check that this address belongs to this PC and that another app is not using the port.')
        } finally { $portProbe.Stop() }

        New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
        $serverProcess = Start-Process -FilePath $nodeExecutable -ArgumentList @('scripts/local-server.mjs') -WorkingDirectory $appDirectory -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'dashboard-server.log') -RedirectStandardError (Join-Path $logDirectory 'dashboard-server-error.log') -PassThru
        Write-Host 'Starting the optimized dashboard. A first build on a new PC can take several minutes.'
    }

    if (-not $ready) {
        $deadline = [DateTime]::UtcNow.AddSeconds($StartupTimeoutSeconds)
        $nextProgress = [DateTime]::UtcNow.AddSeconds(15)
        while (-not $ready -and [DateTime]::UtcNow -lt $deadline) {
            $serverProcess.Refresh()
            if ($serverProcess.HasExited) { throw ('The dashboard process stopped. Check ' + (Join-Path $logDirectory 'dashboard-server-error.log') + ' and dashboard-server.log.') }
            Start-Sleep -Milliseconds 750
            $ready = Test-DashboardReady $startup.healthUrl
            if (-not $ready -and [DateTime]::UtcNow -ge $nextProgress) {
                Write-Host ('Still preparing the dashboard. Logs: ' + $logDirectory)
                $nextProgress = [DateTime]::UtcNow.AddSeconds(15)
            }
        }
        if (-not $ready) { throw ('Startup is taking longer than expected and may still be running. Check ' + $logDirectory + '. Running this launcher again will reconnect to the same startup.') }
    }

    if (-not $NoBrowser) { Start-Process $startup.adminUrl }
    Write-Host ('Dashboard is ready at ' + $startup.adminUrl)
    if ($startup.lanOrderUrl -and $startup.host -ne '127.0.0.1' -and $startup.host -ne 'localhost') { Write-Host ('Customer LAN page: ' + $startup.lanOrderUrl) }
    Write-Host ('The server runs in the background. Logs: ' + $logDirectory)
} catch {
    Write-Host ('Dashboard could not start: ' + $_.Exception.Message) -ForegroundColor Red
    $dashboardExitCode = 1
} finally {
    if ($ownsMutex) { $startupMutex.ReleaseMutex() }
    if ($startupMutex) { $startupMutex.Dispose() }
}
exit $dashboardExitCode
