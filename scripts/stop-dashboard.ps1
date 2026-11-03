$ErrorActionPreference='Stop'
$workspaceDirectory=Split-Path -Parent $PSScriptRoot
$instanceFile=Join-Path $workspaceDirectory 'output\dashboard-instance.json'
if(!(Test-Path -LiteralPath $instanceFile)){Write-Host 'No recorded dashboard process for this copy.';exit 0}
$instance=Get-Content -Raw -LiteralPath $instanceFile|ConvertFrom-Json
$expectedRoot=[IO.Path]::GetFullPath((Join-Path $workspaceDirectory 'app'))
if($instance.root -ne $expectedRoot -or !$instance.pid -or !$instance.processStartedAt){throw 'The process record does not belong to this copy.'}
$running=Get-Process -Id $instance.pid -ErrorAction SilentlyContinue
if(!$running){Write-Host 'This dashboard is already stopped.';exit 0}
if([Math]::Abs(($running.StartTime.ToUniversalTime()-[DateTime]::Parse($instance.processStartedAt).ToUniversalTime()).TotalSeconds) -gt 5){throw 'The recorded process ID has been reused. No process was stopped.'}
function Stop-Children([int]$ParentId){
  foreach($child in @(Get-CimInstance Win32_Process -Filter ('ParentProcessId='+$ParentId))){Stop-Children $child.ProcessId;Stop-Process -Id $child.ProcessId -ErrorAction SilentlyContinue}
}
Stop-Children $instance.pid
Stop-Process -Id $instance.pid -ErrorAction SilentlyContinue
Write-Host 'This dashboard has stopped. Windows print jobs are left in their printer queues.'
