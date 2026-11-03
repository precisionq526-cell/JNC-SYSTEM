param([Parameter(Mandatory=$true)][string]$PrinterName)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
if((Get-Service Spooler).Status -ne 'Running'){throw 'The Windows print spooler is stopped. Run Fix Printer Setup.bat, then refresh.'}
try { $nativeJobs=@(Get-PrintJob -PrinterName $PrinterName -ErrorAction Stop) }
catch { $nativeJobs=@(Get-CimInstance Win32_PrintJob | Where-Object { ($_.Name -replace ',\s*\d+$','') -eq $PrinterName } | ForEach-Object {
  [pscustomobject]@{ID=$_.JobId;DocumentName=$_.Document;JobStatus=$_.JobStatus;TotalPages=$_.TotalPages;PagesPrinted=$_.PagesPrinted;SubmittedTime=$_.TimeSubmitted}
}) }
$jobs = @($nativeJobs | ForEach-Object {
  [pscustomobject]@{ id=$_.ID; document=$_.DocumentName; status=[string]$_.JobStatus; pages=$_.TotalPages; printedPages=$_.PagesPrinted; submittedAt=$(if($_.SubmittedTime){([DateTime]$_.SubmittedTime).ToString('o')}else{''}) }
})
ConvertTo-Json -InputObject $jobs -Depth 3 -Compress
