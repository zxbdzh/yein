param([switch] $PlanOnly)

$ErrorActionPreference = 'Stop'
$recordPath = Join-Path $PSScriptRoot 'installation.json'
if (-not (Test-Path -LiteralPath $recordPath -PathType Leaf)) {
  throw 'Installation record not found. Run the uninstaller from the installed component directory.'
}
$record = Get-Content -LiteralPath $recordPath -Raw -Encoding UTF8 | ConvertFrom-Json
$expectedManifest = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'com.siftmark.bridge.json'))
if ([System.IO.Path]::GetFullPath($record.manifestPath) -ne $expectedManifest) {
  throw 'Installation record does not match this directory.'
}
$allowedKeys = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.siftmark.bridge',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.siftmark.bridge'
)
$changes = @()
foreach ($entry in $record.previous) {
  if ($allowedKeys -notcontains $entry.path) { throw 'Unexpected registry path in installation record.' }
  if (-not (Test-Path -LiteralPath $entry.path)) { continue }
  $key = Get-Item -LiteralPath $entry.path
  if ($key.GetValue('') -ne $expectedManifest) { continue }
  $restore = $null
  if ($entry.value -and (Test-Path -LiteralPath $entry.value -PathType Leaf)) {
    $restore = $entry.value
  }
  $changes += @{ path = $entry.path; restore = $restore }
  if (-not $PlanOnly) {
    if ($restore) { Set-Item -LiteralPath $entry.path -Value $restore }
    else {
      # Get-Item 返回只读键；删除默认值必须显式申请可写句柄 (writable).
      $writableKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($entry.path.Substring('HKCU:\'.Length), $true)
      try { $writableKey.DeleteValue('', $false) }
      finally { $writableKey.Dispose() }
    }
  }
}
if ($PlanOnly) {
  ConvertTo-Json -InputObject $changes -Depth 4
} else {
  Write-Output 'MCP registration removed or the previous installation restored.'
  Write-Output 'Disable external AI access and revoke clients in Siftmark settings.'
  Write-Output "Files retained for review and rollback: $PSScriptRoot"
}
