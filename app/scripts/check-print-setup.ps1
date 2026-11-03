param([string]$PrinterName)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot 'printer-queue-lookup.ps1')
$spooler=Get-Service Spooler -ErrorAction SilentlyContinue
$found=if($PrinterName){Get-JncInstalledPrinter $PrinterName}else{$null}
ConvertTo-Json -InputObject @{
  computerName=$env:COMPUTERNAME
  account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  spoolerRunning=($spooler.Status -eq 'Running')
  selectedPrinterInstalled=$(if($PrinterName){$null -ne $found}else{$null})
  selectedPrinterStatus=$(if($found){[string]$found.PrinterStatus}else{$null})
} -Compress
