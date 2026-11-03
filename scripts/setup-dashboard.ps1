$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$workspaceDirectory=Split-Path -Parent $PSScriptRoot
$appDirectory=Join-Path $workspaceDirectory 'app'
Write-Host 'Select the .env.local settings file from your working shop app. Private settings stay on this PC.'
$dialog=New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title='Select the working shop app settings (.env.local)'
$dialog.Filter='Shop settings (.env.local)|.env.local|All files (*.*)|*.*'
if($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK){throw 'Setup cancelled. Run Setup Dashboard.bat when the shop settings file is available.'}
$settings=[IO.File]::ReadAllText($dialog.FileName)
if($settings -notmatch '(?m)^SUPABASE_SERVICE_ROLE_KEY\s*='){throw 'This file is not the complete shop server settings. Select the .env.local from the working app folder.'}
function Set-Setting([string]$Name,[string]$Value){
  $line=$Name+'="'+$Value.Replace('\','/').Replace('"','')+'"'
  $pattern='(?m)^'+[regex]::Escape($Name)+'\s*=.*$'
  if([regex]::IsMatch($script:settings,$pattern)){$script:settings=[regex]::Replace($script:settings,$pattern,[System.Text.RegularExpressions.MatchEvaluator]{param($match)$line})}else{$script:settings+=[Environment]::NewLine+$line}
}
$localFiles=Join-Path $env:LOCALAPPDATA 'JNC-System\files'
New-Item -ItemType Directory -Force -Path $localFiles|Out-Null
Set-Setting 'KIOSK_LOCAL_PATH' $localFiles
Set-Setting 'KIOSK_RUNTIME_PATH' (Join-Path $localFiles '.runtime')
Set-Setting 'SUMATRA_PDF_PATH' (Join-Path $appDirectory 'vendor\sumatra\SumatraPDF-3.6.1-64.exe')
$network=[System.Windows.Forms.MessageBox]::Show('Allow admin PCs and customer phones on this local network to access this server?','JNC network setup',[System.Windows.Forms.MessageBoxButtons]::YesNo)
$address='127.0.0.1'
if($network -eq [System.Windows.Forms.DialogResult]::Yes){
  $ip=Get-NetIPConfiguration|Where-Object {$_.IPv4DefaultGateway -and $_.IPv4Address}|Select-Object -First 1
  if($ip){$address=[string]$ip.IPv4Address.IPAddress;Set-Setting 'KIOSK_BIND_HOST' '0.0.0.0';Set-Setting 'NEXT_PUBLIC_LAN_IP' $address}else{Set-Setting 'KIOSK_BIND_HOST' '127.0.0.1';Write-Host 'No active LAN address found. Starting on this PC only.'}
}else{Set-Setting 'KIOSK_BIND_HOST' '127.0.0.1';Set-Setting 'NEXT_PUBLIC_LAN_IP' ''}
Set-Setting 'KIOSK_PORT' '3100'
Set-Setting 'KIOSK_APP_URL' ('http://'+$address+':3100')
Set-Setting 'NEXT_PUBLIC_APP_URL' ('http://'+$address+':3100')
[IO.File]::WriteAllText((Join-Path $appDirectory '.env.local'),$settings,[Text.UTF8Encoding]::new($false))
Write-Host 'Settings imported and this PC storage/print paths configured. Run Dashboard.bat is ready.' -ForegroundColor Green
Write-Host 'If devices cannot reach this PC, run Allow Local Network.bat once. Existing customer/runtime data must be transferred separately when moving an active shop server.'
