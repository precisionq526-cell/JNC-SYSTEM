param(
  [Parameter(Mandatory=$true)][string]$PrinterName,
  [Parameter(Mandatory=$true)][Guid]$RequestId,
  [Parameter(Mandatory=$true)][string]$Since,
  [string]$Engine,
  [string]$DocumentPath,
  [string]$PrintSettings,
  [int]$JobId=0
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$marker=$RequestId.ToString()
$sinceTime=[DateTime]::Parse($Since).ToUniversalTime().AddSeconds(-2)
$script:monitoringError=$null
$script:nextEventCheck=[DateTime]::MinValue
. (Join-Path $PSScriptRoot 'printer-queue-lookup.ps1')
function Read-Evidence {
  try { $jobs=@(Get-PrintJob -PrinterName $PrinterName -ErrorAction Stop) }
  catch {
    # PrintManagement is absent on some Windows 10 installations; CIM is built in.
    try { $jobs=@(Get-CimInstance Win32_PrintJob -ErrorAction Stop | Where-Object { ($_.Name -replace ',\s*\d+$','') -eq $PrinterName } | ForEach-Object {
      [pscustomobject]@{ID=$_.JobId;DocumentName=$_.Document;JobStatus=([string]$_.JobStatus+' '+[string]$_.Status)}
    }) } catch { $jobs=@();$script:monitoringError='Windows job status is unavailable. Inspect the output and use Print is done.' }
  }
  $job=$jobs | Where-Object { $_.DocumentName -like ('*'+$marker+'*') -and ($JobId -eq 0 -or $_.ID -eq $JobId) } | Select-Object -First 1
  if($job) {
    $status=[string]$job.JobStatus
    $state='accepted'; $completion=$null; $errorText=$null
    if($status -match 'Error|Offline|PaperOut|Blocked|UserIntervention|Paused') { $state='failed';$errorText=$status }
    elseif($status -match 'Deleted|Deleting') { $state='cancelled';$errorText=$status }
    elseif($status -match 'Printing|Spooling|Rendering') { $state='printing' }
    elseif($status -match 'Printed|Complete') { $state='completed';$completion='windows-job-completed' }
    return @{requestId=$RequestId.ToString();printerName=$PrinterName;jobId=[int]$job.ID;state=$state;windowsStatus=$status;completionSource=$completion;error=$errorText;observedAt=[DateTime]::UtcNow.ToString('o')}
  }
  # Queue disappearance is never completion. Event 307 must identify this exact document and printer.
  if([DateTime]::UtcNow -lt $script:nextEventCheck) { return $null }
  $script:nextEventCheck=[DateTime]::UtcNow.AddSeconds(2)
  $events=@()
  try { $events=@(Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-PrintService/Operational';Id=307;StartTime=$sinceTime.ToLocalTime()} -MaxEvents 2000 -ErrorAction Stop) }
  catch {
    if($_.Exception -is [UnauthorizedAccessException] -or $_.Exception.Message -match 'access is denied|unauthorized') {
      $script:monitoringError='Automatic completion is unavailable for this Windows account. After inspecting the output, use Print is done.'
    }
  }
  foreach($event in $events) {
    $values=$event.Properties
    if($values.Count -ge 8 -and [string]$values[1].Value -like ('*'+$marker+'*') -and [string]$values[4].Value -eq $PrinterName -and ($JobId -eq 0 -or [int]$values[0].Value -eq $JobId)) {
      return @{requestId=$RequestId.ToString();printerName=$PrinterName;jobId=[int]$values[0].Value;state='completed';completionSource='windows-event-307';eventRecordId=$event.RecordId;pages=[int]$values[7].Value;observedAt=$event.TimeCreated.ToUniversalTime().ToString('o')}
    }
  }
  return $null
}
if($Engine) {
  if((Get-Service Spooler).Status -ne 'Running') { throw 'The Windows print spooler is stopped. Run Fix Printer Setup.bat on the shop server, then refresh printers.' }
  $printer=Get-JncInstalledPrinter $PrinterName
  if(!$printer) { throw 'The selected printer is no longer installed. Refresh and select an available Windows printer.' }
  if([string]$printer.PrinterStatus -match 'Offline|Error|PaperOut|PaperJam|Paused|NotAvailable') { throw ('The printer is not ready: '+$printer.PrinterStatus) }
  if(!(Test-Path -LiteralPath $Engine -PathType Leaf) -or !(Test-Path -LiteralPath $DocumentPath -PathType Leaf)) { throw 'The print engine or prepared document is missing.' }
  # Escape each native argument; no shell executes customer filenames or printer names.
  function Quote-Argument([string]$Value) { return '"'+(($Value -replace '(\\*)"','$1$1\"') -replace '(\\+)$','$1$1')+'"' }
  $arguments='-print-to '+(Quote-Argument $PrinterName)+' -print-settings '+(Quote-Argument $PrintSettings)+' -silent '+(Quote-Argument $DocumentPath)
  $process=Start-Process -FilePath $Engine -ArgumentList $arguments -WindowStyle Hidden -PassThru
  # Retain the process handle before a fast engine exits, including PS 5.1.
  $null=$process.Handle
  $deadline=[DateTime]::UtcNow.AddSeconds(35)
  do {
    $evidence=Read-Evidence
    if($evidence) { ConvertTo-Json -InputObject $evidence -Compress; exit 0 }
    $process.Refresh()
    if($process.HasExited) {
      $process.WaitForExit()
      if($process.ExitCode -ne 0) { throw ('The PDF print engine exited with code '+$process.ExitCode+'. Check the Windows queue before retrying.') }
      # A successful engine exit confirms submission, never physical completion.
      ConvertTo-Json -InputObject @{requestId=$RequestId.ToString();printerName=$PrinterName;state='submitted';engine='sumatra';exitCode=0;error=$script:monitoringError;observedAt=[DateTime]::UtcNow.ToString('o')} -Compress
      exit 0
    }
    Start-Sleep -Milliseconds 300
  } while([DateTime]::UtcNow -lt $deadline)
  ConvertTo-Json -InputObject @{requestId=$RequestId.ToString();printerName=$PrinterName;state='unknown';error='No matching Windows print job or completion event was observed. Inspect the queue and sheets before retrying.'} -Compress
} else {
  $evidence=Read-Evidence
  if(!$evidence) { $message=$script:monitoringError;if(!$message){$message='Windows has not reported a matching completion event. After inspecting the output, use Print is done.'};$evidence=@{requestId=$RequestId.ToString();printerName=$PrinterName;jobId=$JobId;state='unknown';error=$message} }
  ConvertTo-Json -InputObject $evidence -Compress
}
