# Read only: use the same fallback order as discovery. Printer names are matched
# literally, including brackets, commas and Unicode characters.
function Get-JncInstalledPrinter([string]$Name) {
  try {
    $found = Get-Printer -ErrorAction Stop | Where-Object { $_.Name -eq $Name } | Select-Object -First 1
    if($found) { return $found }
  } catch { }
  try {
    $found = Get-CimInstance -ClassName Win32_Printer -OperationTimeoutSec 5 -ErrorAction Stop | Where-Object { $_.Name -eq $Name } | Select-Object -First 1
    if($found) { return $found }
  } catch { }
  try {
    Add-Type -AssemblyName System.Drawing
    if(@([System.Drawing.Printing.PrinterSettings]::InstalledPrinters) -contains $Name) {
      return [pscustomobject]@{Name=$Name;PrinterStatus='Unknown';LookupSource='InstalledPrinters'}
    }
  } catch { }
  return $null
}
