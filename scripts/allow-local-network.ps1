$ErrorActionPreference='Stop'
$ruleName='JNC Dashboard Local Network'
if(!(Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)){
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3100 -Profile Private -RemoteAddress LocalSubnet|Out-Null
}
Write-Host 'Port 3100 is allowed for devices on your Private local network. Set this shop LAN to Private in Windows network settings.'
