[CmdletBinding()]
param([ValidateSet('Chrome','Edge','Both')][string]$Browser = 'Both')
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'HuajingGemini'
$origins = @()
foreach ($b in 'Chrome','Edge') {
    $file = Join-Path $root "$b.json"
    if ($Browser -eq 'Both' -or $Browser -eq $b) {
        $vendor = if ($b -eq 'Chrome') { 'Google\Chrome' } else { 'Microsoft\Edge' }
        $path = "Software\$vendor\NativeMessagingHosts\com.huajing.gemini"
        $hk = [Microsoft.Win32.Registry]::CurrentUser
        $sub = $hk.OpenSubKey($path)
        if ($null -ne $sub) {
            try { $owned = $sub.GetValue('') -eq $file } finally { $sub.Close() }
            if ($owned) { $hk.DeleteSubKey($path) }
        }
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    } elseif (Test-Path -LiteralPath $file) {
        $origins += (Get-Content -Raw -Encoding UTF8 -LiteralPath $file | ConvertFrom-Json).allowed_origins
    }
}
if ($origins.Count) {
    [IO.File]::WriteAllLines((Join-Path $root 'origins.txt'), [string[]]$origins, (New-Object System.Text.UTF8Encoding($false)))
} else {
    foreach ($name in 'origins.txt','pair.key','HuajingHost.exe') {
        $file = Join-Path $root $name
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}
Write-Host 'Unregistered. Remove the unpacked extension from the browser as well.'
