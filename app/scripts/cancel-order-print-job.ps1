param(
  [Parameter(Mandatory=$true)][string]$PrinterName,
  [Parameter(Mandatory=$true)][int]$JobId,
  [Parameter(Mandatory=$true)][string]$ExpectedRequestId,
  [Parameter(Mandatory=$true)][int]$MaximumPrintedSides
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
if ($ExpectedRequestId -notmatch '^[0-9a-fA-F-]{36}$' -or $JobId -lt 1 -or $MaximumPrintedSides -lt 0) { throw 'Invalid print recovery identifiers.' }
if((Get-Service Spooler).Status -ne 'Running'){throw 'The Windows print spooler is stopped. Run Fix Printer Setup.bat on the shop server.'}
$native=$true
try { $job=Get-PrintJob -PrinterName $PrinterName -ID $JobId -ErrorAction Stop }
catch {
  $native=$false
  $cimJob=Get-CimInstance Win32_PrintJob -ErrorAction Stop | Where-Object { $_.JobId -eq $JobId -and ($_.Name -replace ',\s*\d+$','') -eq $PrinterName } | Select-Object -First 1
  if($cimJob){$job=[pscustomobject]@{DocumentName=$cimJob.Document;PagesPrinted=$cimJob.PagesPrinted}}else{$job=$null}
}
if(!$job){throw 'The identified original job is no longer queued. Check the output before reprinting.'}
if ($job.DocumentName -notlike "*$ExpectedRequestId*") { throw 'The queued job does not match this print receipt. No job was removed.' }
if ($job.PagesPrinted -gt $MaximumPrintedSides) { throw 'The driver reports more printed sides. Recheck the actual output before re-routing.' }
if($native){
  Remove-PrintJob -PrinterName $PrinterName -ID $JobId -ErrorAction Stop
  $remaining=Get-PrintJob -PrinterName $PrinterName -ID $JobId -ErrorAction SilentlyContinue
}else{
  # Remove only the already-verified CIM instance. No spool directory is cleared.
  $cimJob | Remove-CimInstance -ErrorAction Stop
  $remaining=Get-CimInstance Win32_PrintJob -ErrorAction Stop | Where-Object { $_.JobId -eq $JobId -and ($_.Name -replace ',\s*\d+$','') -eq $PrinterName }
}
if ($remaining) { throw 'The original queue job is still present. No replacement was submitted.' }
ConvertTo-Json -Compress -InputObject @{removed=$true;jobId=$JobId;printedSides=$job.PagesPrinted}
