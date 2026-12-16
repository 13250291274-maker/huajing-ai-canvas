[CmdletBinding()]
param(
  [ValidateSet('Chrome', 'Edge')][Parameter(Mandatory=$true)][string]$Browser,
  [ValidatePattern('^[a-p]{32}$')][Parameter(Mandatory=$true)][string]$ExtensionId
)
$ErrorActionPreference = 'Stop'
if ($ExtensionId -cnotmatch '^[a-p]{32}$') { throw 'Invalid extension ID' }
$root = Join-Path $env:LOCALAPPDATA 'HuajingGemini'
$null = New-Item -ItemType Directory -Path $root -Force
$exe = Join-Path $root 'HuajingHost.exe'
$key = Join-Path $root 'pair.key'
if (!(Test-Path -LiteralPath $key)) {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    [IO.File]::WriteAllBytes($key, $bytes)
}
# Compile before replacing an existing executable. Uses Windows .NET Framework.
$temp = Join-Path $root ("host-" + [Guid]::NewGuid().ToString('N') + ".exe")
Add-Type -Path (Join-Path $PSScriptRoot 'Host.cs') -OutputAssembly $temp -OutputType ConsoleApplication
Move-Item -LiteralPath $temp -Destination $exe -Force
$name = 'com.huajing.gemini'
$manifest = Join-Path $root "$Browser.json"
$origin = "chrome-extension://$ExtensionId/"
$data = @{name=$name; description='Huajing Gemini'; path=$exe; type='stdio'; allowed_origins=@($origin)}
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($manifest, ($data | ConvertTo-Json -Depth 4), $utf8)
$origins = foreach ($b in 'Chrome','Edge') {
    $file = Join-Path $root "$b.json"
    if (Test-Path -LiteralPath $file) { (Get-Content -Raw -Encoding UTF8 -LiteralPath $file | ConvertFrom-Json).allowed_origins }
}
[IO.File]::WriteAllLines((Join-Path $root 'origins.txt'), [string[]]@($origins), $utf8)
$vendor = if ($Browser -eq 'Chrome') { 'Google\Chrome' } else { 'Microsoft\Edge' }
$reg = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\$vendor\NativeMessagingHosts\$name")
try { $reg.SetValue('', $manifest) } finally { $reg.Close() }
Write-Host "Registered for $Browser. Restart Huajing. No prompt or Google credentials were stored."
