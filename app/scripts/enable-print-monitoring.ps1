param([string]$DashboardAccountSid)
$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Open PowerShell as Administrator and run this script to enable Windows print completion logging.' }
Set-Service -Name Spooler -StartupType Automatic
Start-Service -Name Spooler
if((Get-Service Spooler).Status -ne 'Running') { throw 'The Windows print spooler could not start. Check Windows printer settings.' }
$logName='Microsoft-Windows-PrintService/Operational'
& wevtutil.exe sl $logName /e:true
if($LASTEXITCODE -ne 0) { throw 'Windows did not enable print completion logging.' }
$log=Get-WinEvent -ListLog $logName
if(!$log.IsEnabled) { throw 'Print completion logging is still disabled.' }
$configuration=[System.Diagnostics.Eventing.Reader.EventLogConfiguration]::new($logName)
try {
  $descriptor=[System.Security.AccessControl.CommonSecurityDescriptor]::new($false,$false,$configuration.SecurityDescriptor)
  $accountSid=if($DashboardAccountSid){[System.Security.Principal.SecurityIdentifier]::new($DashboardAccountSid)}else{[System.Security.Principal.WindowsIdentity]::GetCurrent().User}
  $hasReadAccess=$false
  foreach($ace in $descriptor.DiscretionaryAcl) {
    if($ace -is [System.Security.AccessControl.CommonAce] -and $ace.AceQualifier -eq [System.Security.AccessControl.AceQualifier]::AccessAllowed -and
      $ace.SecurityIdentifier.Value -eq $accountSid.Value -and ($ace.AccessMask -band 1) -eq 1) { $hasReadAccess=$true;break }
  }
  if(!$hasReadAccess) {
    # Grant the dashboard account read access to this one log only; do not add it to the broad Event Log Readers group.
    $descriptor.DiscretionaryAcl.AddAccess([System.Security.AccessControl.AccessControlType]::Allow,$accountSid,1,
      [System.Security.AccessControl.InheritanceFlags]::None,[System.Security.AccessControl.PropagationFlags]::None)
    $configuration.SecurityDescriptor=$descriptor.GetSddlForm([System.Security.AccessControl.AccessControlSections]::All)
    $configuration.SaveChanges()
  }
} finally { $configuration.Dispose() }
$verify=[System.Diagnostics.Eventing.Reader.EventLogConfiguration]::new($logName)
try {
  $verifiedDescriptor=[System.Security.AccessControl.CommonSecurityDescriptor]::new($false,$false,$verify.SecurityDescriptor)
  $verifiedSid=$accountSid
  $verifiedReadAccess=@($verifiedDescriptor.DiscretionaryAcl | Where-Object {
    $_ -is [System.Security.AccessControl.CommonAce] -and $_.AceQualifier -eq [System.Security.AccessControl.AceQualifier]::AccessAllowed -and
    $_.SecurityIdentifier.Value -eq $verifiedSid.Value -and ($_.AccessMask -band 1) -eq 1
  }).Count -gt 0
  if(!$verifiedReadAccess -or !$verify.IsEnabled) { throw 'Windows did not verify print-completion log access for this account.' }
} finally { $verify.Dispose() }
Write-Output 'The print spooler is running and completion logging is enabled for the dashboard account. Restart the dashboard. No queued jobs were cleared and no print job was submitted.'
