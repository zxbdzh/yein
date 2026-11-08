param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-p]{32}$')]
  [string[]] $ExtensionId,
  [switch] $PlanOnly,
  [switch] $PrepareOnly
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.siftmark.bridge'
$installRoot = Join-Path $env:LOCALAPPDATA 'Siftmark\Bridge'
$installDirectory = Join-Path $installRoot ([Guid]::NewGuid().ToString())
$vectorExtensionPath = Join-Path $installDirectory 'vec0.dll'
$registryPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
)
$origins = @($ExtensionId | Select-Object -Unique | ForEach-Object { "chrome-extension://$_/" })

if ($PlanOnly) {
  [ordered]@{
    host = $hostName
    allowedOrigins = $origins
    registryPaths = $registryPaths
    installDirectory = $installDirectory
    requiresAdministrator = $false
    minimumNodeVersion = '22.13.0'
    vectorExtensionPath = $vectorExtensionPath
  } | ConvertTo-Json -Depth 6
  return
}

$nodePath = (Get-Command node -ErrorAction Stop).Source
$nodeVersion = [version](& $nodePath -p 'process.versions.node')
if ($LASTEXITCODE -ne 0 -or $nodeVersion -lt [version]'22.13.0') {
  throw 'Install Node.js 22.13.0 or newer before installing the MCP component.'
}
$serverSource = Join-Path $PSScriptRoot 'server.cjs'
$vectorExtensionSource = Join-Path $PSScriptRoot 'vec0.dll'
$nativeSource = Join-Path $PSScriptRoot 'NativeHost.cs'
$uninstallerSource = Join-Path $PSScriptRoot 'uninstall.ps1'
foreach ($source in @($serverSource, $nativeSource, $uninstallerSource)) {
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw "Incomplete component package: $source"
  }
}

$previous = @()
foreach ($registryPath in $(if ($PrepareOnly) { @() } else { $registryPaths })) {
  $priorValue = $null
  if (Test-Path -LiteralPath $registryPath) {
    $priorValue = (Get-Item -LiteralPath $registryPath).GetValue('')
    if ($priorValue -and (Test-Path -LiteralPath $priorValue -PathType Leaf)) {
      $priorManifest = Get-Content -LiteralPath $priorValue -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($priorManifest.name -eq $hostName) {
        foreach ($origin in $priorManifest.allowed_origins) {
          if ($origin -match '^chrome-extension://[a-p]{32}/$') { $origins += $origin }
        }
      }
    }
  }
  $previous += @{ path = $registryPath; value = $priorValue }
}
$origins = @($origins | Select-Object -Unique)
New-Item -ItemType Directory -Path $installDirectory -ErrorAction Stop | Out-Null
$serverPath = Join-Path $installDirectory 'server.cjs'
$nativePath = Join-Path $installDirectory 'siftmark-bridge.exe'
$manifestPath = Join-Path $installDirectory 'com.siftmark.bridge.json'
$utf8 = New-Object System.Text.UTF8Encoding($false)

Copy-Item -LiteralPath $serverSource -Destination $serverPath
# 缺少固定 DLL 的旧包仍可安装，运行时仅降级为关键词检索。
if (Test-Path -LiteralPath $vectorExtensionSource -PathType Leaf) {
  Copy-Item -LiteralPath $vectorExtensionSource -Destination $vectorExtensionPath
}
Copy-Item -LiteralPath $uninstallerSource -Destination (Join-Path $installDirectory 'uninstall.ps1')
Add-Type -TypeDefinition (Get-Content -LiteralPath $nativeSource -Raw -Encoding UTF8) `
  -OutputAssembly $nativePath -OutputType ConsoleApplication `
  -ReferencedAssemblies 'System.dll', 'System.Core.dll', 'System.Web.Extensions.dll'
[System.IO.File]::WriteAllText($manifestPath, (@{
  name = $hostName
  description = 'Siftmark read-only MCP bridge'
  path = $nativePath
  type = 'stdio'
  allowed_origins = $origins
} | ConvertTo-Json -Depth 6), $utf8)
[System.IO.File]::WriteAllText((Join-Path $installDirectory 'installation.json'), (@{
  manifestPath = $manifestPath
  previous = $previous
} | ConvertTo-Json -Depth 6), $utf8)

if ($PrepareOnly) {
  [ordered]@{
    manifestPath = $manifestPath
    nativePath = $nativePath
    serverPath = $serverPath
    vectorExtensionPath = $vectorExtensionPath
    registryChanged = $false
  } | ConvertTo-Json -Depth 4
  return
}

try {
  foreach ($registryPath in $registryPaths) {
    New-Item -Path $registryPath -Force | Out-Null
    Set-Item -LiteralPath $registryPath -Value $manifestPath
  }
} catch {
  foreach ($entry in $previous) {
    if ($entry.value) { Set-Item -LiteralPath $entry.path -Value $entry.value }
    elseif (Test-Path -LiteralPath $entry.path) {
      (Get-Item -LiteralPath $entry.path).DeleteValue('', $false)
    }
  }
  throw
}

Write-Output "Installed MCP component for the current Windows user."
Write-Output "MCP server file: $serverPath"
Write-Output "Node executable: $nodePath"
Write-Output "Return to Siftmark settings and enable the read-only connection."
Write-Output "To unregister: powershell -NoProfile -ExecutionPolicy Bypass -File `"$installDirectory\uninstall.ps1`""
