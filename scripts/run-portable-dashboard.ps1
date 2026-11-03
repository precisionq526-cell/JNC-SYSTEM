param([switch]$NoBrowser)
$ErrorActionPreference='Stop'
$workspaceDirectory=Split-Path -Parent $PSScriptRoot
$appDirectory=Join-Path $workspaceDirectory 'app'
$nodeExecutable=Join-Path $workspaceDirectory 'runtime\node.exe'
$logDirectory=Join-Path $workspaceDirectory 'output'
function Test-Ready([string]$Url) {
  try{$page=Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3;return $page.StatusCode -eq 200 -and $page.Content.Contains('customer-shell')}catch{return $false}
}
try {
  if(!(Test-Path -LiteralPath $nodeExecutable)){throw 'The bundled runtime is missing. Extract the entire Windows-ready ZIP again.'}
  if(!(Test-Path -LiteralPath (Join-Path $appDirectory '.env.local'))){& (Join-Path $PSScriptRoot 'setup-dashboard.ps1')}
  $checked=& $nodeExecutable (Join-Path $appDirectory 'scripts\portable-server.mjs') --check 2>&1
  if($LASTEXITCODE -ne 0){throw ($checked -join [Environment]::NewLine)}
  $config=($checked -join [Environment]::NewLine)|ConvertFrom-Json
  $instance=$null;$ownedProcess=$null
  if(Test-Path -LiteralPath $config.instancePath){try{$instance=Get-Content -Raw -LiteralPath $config.instancePath|ConvertFrom-Json}catch{}}
  if($instance -and $instance.root -eq $config.root -and $instance.pid -and $instance.processStartedAt){
    $candidate=Get-Process -Id $instance.pid -ErrorAction SilentlyContinue
    if($candidate -and [Math]::Abs(($candidate.StartTime.ToUniversalTime()-[DateTime]::Parse($instance.processStartedAt).ToUniversalTime()).TotalSeconds) -lt 5){$ownedProcess=$candidate}
  }
  $ready=Test-Ready $config.healthUrl
  if($ownedProcess -and $instance.fingerprint -ne $config.fingerprint){& (Join-Path $PSScriptRoot 'stop-dashboard.ps1');$ownedProcess=$null;$ready=$false}
  if($ready -and !$ownedProcess){throw ('Another dashboard is already using port '+$config.port+'. Run Stop Dashboard.bat in its folder, then start this copy.')}
  if(!$ready -and !$ownedProcess){
    New-Item -ItemType Directory -Path $logDirectory -Force|Out-Null
    $ownedProcess=Start-Process -FilePath $nodeExecutable -ArgumentList @('scripts/portable-server.mjs') -WorkingDirectory $appDirectory -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'dashboard-server.log') -RedirectStandardError (Join-Path $logDirectory 'dashboard-server-error.log') -PassThru
    Write-Host 'Starting the ready-built dashboard. No installation or compilation is needed.'
  }
  $deadline=[DateTime]::UtcNow.AddSeconds(90)
  while(!$ready -and [DateTime]::UtcNow -lt $deadline){
    $ownedProcess.Refresh()
    if($ownedProcess.HasExited){$details=Get-Content -LiteralPath (Join-Path $logDirectory 'dashboard-server-error.log') -Tail 12 -ErrorAction SilentlyContinue;throw ('Dashboard stopped: '+($details -join [Environment]::NewLine))}
    Start-Sleep -Milliseconds 500;$ready=Test-Ready $config.healthUrl
  }
  if(!$ready){throw ('Startup has not finished. Open '+(Join-Path $logDirectory 'dashboard-server-error.log')+' for the actual error.')}
  if(!$NoBrowser){Start-Process $config.adminUrl}
  Write-Host ('Dashboard is ready: '+$config.adminUrl) -ForegroundColor Green
  Write-Host 'Use Stop Dashboard.bat before moving the folder or replacing this release.'
}catch{Write-Host $_.Exception.Message -ForegroundColor Red;exit 1}
