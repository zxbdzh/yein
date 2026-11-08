param(
  [Parameter(Mandatory = $true)][string] $TemporaryRoot,
  [Parameter(Mandatory = $true)][Guid] $RegistryId,
  [string] $PackageDirectory,
  [string] $UpgradePackageDirectory,
  [string] $NodePath,
  [ValidateSet('install', 'upgrade', 'origins', 'foreign-previous', 'foreign-current', 'wrong-directory', 'wrong-registry')][string] $Scenario = 'install',
  [switch] $CleanupOnly
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$registryRoot = "Software\SiftmarkMcpLifecycle-$RegistryId"
$ownerName = 'SiftmarkLifecycleOwner'
$hostName = 'com.siftmark.bridge'
$registryPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName"
)
$relativePaths = @($registryPaths | ForEach-Object { $_.Substring('HKCU:\'.Length) })

function Assert-TemporaryPath([string] $Candidate) {
  $root = [IO.Path]::GetFullPath($TemporaryRoot).TrimEnd('\') + '\'
  $fullPath = [IO.Path]::GetFullPath($Candidate)
  if (-not $fullPath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Path is outside the temporary root: $Candidate"
  }
}

if ([IO.Path]::GetFileName($TemporaryRoot) -notmatch '^siftmark-mcp-lifecycle-[a-zA-Z0-9]+$') {
  throw 'Unexpected temporary root name.'
}
if ($registryRoot -notmatch '^Software\\SiftmarkMcpLifecycle-[0-9a-f-]{36}$') {
  throw 'Unexpected registry cleanup path.'
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class SiftmarkLifecycleRegistry
{
    [DllImport("advapi32.dll")]
    public static extern int RegOpenCurrentUser(int access, out IntPtr handle);

    [DllImport("advapi32.dll")]
    public static extern int RegOverridePredefKey(IntPtr predefined, IntPtr replacement);
}
'@

$realHandle = [IntPtr]::Zero
$opened = [SiftmarkLifecycleRegistry]::RegOpenCurrentUser(0xF003F, [ref] $realHandle)
if ($opened -ne 0) { throw "RegOpenCurrentUser failed: $opened" }
$safeHandle = New-Object Microsoft.Win32.SafeHandles.SafeRegistryHandle($realHandle, $true)
# 保留非预定义的真实根句柄，重定向期间仅用它核对原注册和清理自己的随机子键。
$realUser = [Microsoft.Win32.RegistryKey]::FromHandle($safeHandle)

function Remove-OwnedRegistryRoot {
  $ownedKey = $realUser.OpenSubKey($registryRoot)
  if ($null -eq $ownedKey) { return }
  try {
    if ($ownedKey.GetValue($ownerName) -ne $TemporaryRoot) {
      throw 'Refusing to clean a registry key without this test ownership marker.'
    }
  } finally {
    $ownedKey.Dispose()
  }
  $realUser.DeleteSubKeyTree($registryRoot, $false)
}

if ($CleanupOnly) {
  try { Remove-OwnedRegistryRoot } finally { $realUser.Dispose(); $safeHandle.Dispose() }
  return
}

function Get-RealRegistrations {
  @($relativePaths | ForEach-Object {
    $key = $realUser.OpenSubKey($_)
    try {
      if ($null -eq $key) { @{ exists = $false }; return }
      $values = @($key.GetValueNames() | Sort-Object | ForEach-Object {
        @{ name = $_; kind = $key.GetValueKind($_).ToString(); value = $key.GetValue($_) }
      })
      @{ exists = $true; values = $values; children = @($key.GetSubKeyNames() | Sort-Object) }
    } finally {
      if ($null -ne $key) { $key.Dispose() }
    }
  }) | ConvertTo-Json -Depth 12 -Compress
}

function Get-Registrations {
  @($registryPaths | ForEach-Object {
    $value = $null
    if (Test-Path -LiteralPath $_) {
      $key = Get-Item -LiteralPath $_
      try { $value = $key.GetValue('') } finally { $key.Dispose() }
    }
    @{ path = $_; value = $value }
  })
}

function Get-Installation([string] $Directory) {
  Assert-TemporaryPath $Directory
  $manifestPath = Join-Path $Directory "$hostName.json"
  $files = @(Get-ChildItem -LiteralPath $Directory -File | ForEach-Object {
    $bytes = [IO.File]::ReadAllBytes($_.FullName)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
      $digest = [BitConverter]::ToString($algorithm.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
    } finally { $algorithm.Dispose() }
    @{
      name = $_.Name
      size = $_.Length
      sha256 = $digest
      prefix = [BitConverter]::ToString($bytes, 0, [Math]::Min(2, $bytes.Length)).Replace('-', '').ToLowerInvariant()
    }
  })
  @{
    directory = $Directory
    manifestPath = $manifestPath
    manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    record = Get-Content -LiteralPath (Join-Path $Directory 'installation.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    files = $files
  }
}

function Invoke-Installation([string[]] $ExtensionIds, [string] $SourceDirectory = $PackageDirectory) {
  Assert-TemporaryPath $SourceDirectory
  $installRoot = Join-Path $env:LOCALAPPDATA 'Siftmark\Bridge'
  Assert-TemporaryPath $installRoot
  $before = @(Get-ChildItem -LiteralPath $installRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object Name)
  & (Join-Path $SourceDirectory 'install.ps1') -ExtensionId $ExtensionIds | Out-Null
  $created = @(Get-ChildItem -LiteralPath $installRoot -Directory | Where-Object { $_.Name -notin $before })
  if ($created.Count -ne 1) { throw 'The installer did not create exactly one component directory.' }
  Get-Installation $created[0].FullName
}

function Invoke-Uninstallation($Installation) {
  Assert-TemporaryPath $Installation.directory
  & (Join-Path $Installation.directory 'uninstall.ps1') | Out-Null
}

function New-PriorManifest([string] $Leaf, [string] $Name, [string[]] $Origins) {
  $path = Join-Path $TemporaryRoot $Leaf
  Assert-TemporaryPath $path
  [IO.File]::WriteAllText($path, (@{
    name = $Name
    allowed_origins = $Origins
  } | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
  $path
}

function Set-Registration([int] $Index, [string] $Value) {
  Assert-TemporaryPath $Value
  New-Item -Path $registryPaths[$Index] -Force | Out-Null
  Set-Item -LiteralPath $registryPaths[$Index] -Value $Value
}

function Get-UnrelatedRegistrations {
  @($registryPaths | ForEach-Object {
    $path = $_.Replace($hostName, 'com.example.unrelated')
    $key = Get-Item -LiteralPath $path
    try {
      @{ path = $path; value = $key.GetValue(''); marker = $key.GetValue('marker') }
    } finally { $key.Dispose() }
  })
}

$sandbox = $null
$redirected = $false
$result = $null
$isolation = [ordered]@{
  providerVerified = $false
  realRegistrationsUnchanged = $false
  registryRootRemoved = $false
  redirectReset = $false
}
$realBefore = Get-RealRegistrations
try {
  Assert-TemporaryPath $env:LOCALAPPDATA
  Assert-TemporaryPath $env:TEMP
  if ((Get-Command node -ErrorAction Stop).Source -ne $NodePath) { throw 'The Node executable is not pinned.' }
  $existingSandbox = $realUser.OpenSubKey($registryRoot)
  if ($null -ne $existingSandbox) {
    $existingSandbox.Dispose()
    throw 'The random registry sandbox already exists.'
  }
  $sandbox = $realUser.CreateSubKey($registryRoot)
  $sandbox.SetValue($ownerName, $TemporaryRoot)

  # Registry Provider 可能缓存 HKCU；先卸载驱动器，再重建并核对每个目标路径的哨兵。
  Remove-PSDrive -Name HKCU -Force
  $status = [SiftmarkLifecycleRegistry]::RegOverridePredefKey(
    [IntPtr]::new(-2147483647), $sandbox.Handle.DangerousGetHandle())
  if ($status -ne 0) { throw "RegOverridePredefKey failed: $status" }
  $redirected = $true
  New-PSDrive -Name HKCU -PSProvider Registry -Root HKEY_CURRENT_USER | Out-Null
  $providerRoot = Get-Item -LiteralPath 'HKCU:\'
  try {
    if ($providerRoot.GetValue($ownerName) -ne $TemporaryRoot) { throw 'HKCU provider is not isolated.' }
  } finally { $providerRoot.Dispose() }
  foreach ($index in 0..1) {
    $probe = $sandbox.CreateSubKey($relativePaths[$index])
    try { $probe.SetValue($ownerName, $TemporaryRoot) } finally { $probe.Dispose() }
    $providerProbe = Get-Item -LiteralPath $registryPaths[$index]
    try {
      if ($providerProbe.GetValue($ownerName) -ne $TemporaryRoot) { throw 'Browser registry path is not isolated.' }
    } finally { $providerProbe.Dispose() }
    $sandbox.DeleteSubKeyTree($relativePaths[$index], $false)
  }
  $isolation.providerVerified = $true

  switch ($Scenario) {
    'install' {
      $installed = Invoke-Installation @(('a' * 32), ('b' * 32), ('a' * 32))
      $result = @{ installed = $installed; registrations = @(Get-Registrations) }
    }
    'upgrade' {
      $installed = Invoke-Installation @(('a' * 32))
      $repeated = Invoke-Installation @(('a' * 32))
      $upgraded = Invoke-Installation @(('b' * 32)) $UpgradePackageDirectory
      $result = @{
        installed = $installed
        repeated = $repeated
        upgraded = $upgraded
        registrations = @(Get-Registrations)
      }
      Invoke-Uninstallation $installed
      $result.afterStaleUninstall = @(Get-Registrations)
      Invoke-Uninstallation $upgraded
      $result.afterUpgradeUninstall = @(Get-Registrations)
      Invoke-Uninstallation $repeated
      $result.afterRepeatUninstall = @(Get-Registrations)
      Invoke-Uninstallation $installed
      $result.afterInitialUninstall = @(Get-Registrations)
      Invoke-Uninstallation $installed
      $result.afterSecondUninstall = @(Get-Registrations)
      # 卸载脚本只撤销归属注册；组件目录应保留，避免误删其他版本正在使用的文件。
      $result.retained = @($installed, $repeated, $upgraded | ForEach-Object {
        Get-Installation $_.directory
      })
    }
    'origins' {
      $chrome = New-PriorManifest 'previous-chrome.json' $hostName @(
        "chrome-extension://$('c' * 32)/",
        "chrome-extension://$('a' * 32)/",
        'https://example.invalid/',
        "chrome-extension://$('q' * 32)/",
        "chrome-extension://$('d' * 32)/extra"
      )
      $edge = New-PriorManifest 'previous-edge.json' $hostName @(
        "chrome-extension://$('d' * 32)/", "chrome-extension://$('c' * 32)/"
      )
      Set-Registration 0 $chrome
      Set-Registration 1 $edge
      $previous = @(Get-Registrations)
      $installed = Invoke-Installation @(('a' * 32), ('b' * 32))
      $result = @{
        installed = $installed
        previousRegistrations = $previous
        registrations = @(Get-Registrations)
      }
      Invoke-Uninstallation $installed
      $result.afterUninstall = @(Get-Registrations)
      $result.retained = Get-Installation $installed.directory
    }
    'foreign-previous' {
      $foreign = New-PriorManifest 'foreign-host.json' 'com.example.other' @(
        "chrome-extension://$('c' * 32)/"
      )
      Set-Registration 0 $foreign
      Set-Registration 1 (Join-Path $TemporaryRoot 'missing-previous.json')
      $previous = @(Get-Registrations)
      $installed = Invoke-Installation @(('a' * 32))
      $result = @{
        installed = $installed
        previousRegistrations = $previous
        registrations = @(Get-Registrations)
      }
      Invoke-Uninstallation $installed
      $result.afterUninstall = @(Get-Registrations)
      $result.retained = Get-Installation $installed.directory
    }
    'foreign-current' {
      $foreign = New-PriorManifest 'foreign-current.json' 'com.example.other' @(
        "chrome-extension://$('c' * 32)/"
      )
      foreach ($path in $registryPaths) {
        $unrelated = $path.Replace($hostName, 'com.example.unrelated')
        New-Item -Path $unrelated -Force | Out-Null
        Set-Item -LiteralPath $unrelated -Value $foreign
        New-ItemProperty -LiteralPath $unrelated -Name 'marker' -Value 'preserve-this-value' | Out-Null
      }
      $unrelatedBefore = @(Get-UnrelatedRegistrations)
      $installed = Invoke-Installation @(('a' * 32))
      $registered = @(Get-Registrations)
      Set-Registration 0 $foreign
      Set-Registration 1 $foreign
      $previous = @(Get-Registrations)
      Invoke-Uninstallation $installed
      $result = @{
        installed = $installed
        registrations = $registered
        previousRegistrations = $previous
        afterUninstall = @(Get-Registrations)
        unrelatedBefore = $unrelatedBefore
        unrelatedAfter = @(Get-UnrelatedRegistrations)
        retained = Get-Installation $installed.directory
      }
    }
    { $_ -in @('wrong-directory', 'wrong-registry') } {
      $installed = Invoke-Installation @(('a' * 32))
      $registered = @(Get-Registrations)
      $record = $installed.record.PSObject.Copy()
      if ($Scenario -eq 'wrong-directory') {
        $record.manifestPath = Join-Path $TemporaryRoot 'another-component.json'
      } else {
        foreach ($path in $registryPaths) {
          $unrelated = $path.Replace($hostName, 'com.example.unrelated')
          New-Item -Path $unrelated -Force | Out-Null
          Set-Item -LiteralPath $unrelated -Value $installed.manifestPath
          New-ItemProperty -LiteralPath $unrelated -Name 'marker' -Value 'preserve-this-value' | Out-Null
        }
        $unrelatedBefore = @(Get-UnrelatedRegistrations)
        $record.previous[0].path = $registryPaths[0].Replace($hostName, 'com.example.unrelated')
      }
      $recordPath = Join-Path $installed.directory 'installation.json'
      Assert-TemporaryPath $recordPath
      [IO.File]::WriteAllText($recordPath, ($record | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
      $rejection = $null
      try { Invoke-Uninstallation $installed } catch { $rejection = $_.Exception.Message }
      $result = @{
        installed = $installed
        registrations = $registered
        rejection = $rejection
        afterUninstall = @(Get-Registrations)
      }
      if ($Scenario -eq 'wrong-registry') {
        $result.unrelatedBefore = $unrelatedBefore
        $result.unrelatedAfter = @(Get-UnrelatedRegistrations)
      }
    }
  }
} finally {
  try {
    if ($redirected) {
      Remove-PSDrive -Name HKCU -Force -ErrorAction SilentlyContinue
      $status = [SiftmarkLifecycleRegistry]::RegOverridePredefKey([IntPtr]::new(-2147483647), [IntPtr]::Zero)
      if ($status -ne 0) { throw "Resetting RegOverridePredefKey failed: $status" }
      $isolation.redirectReset = $true
    }
    $isolation.realRegistrationsUnchanged = (Get-RealRegistrations) -eq $realBefore
  } finally {
    if ($null -ne $sandbox) { $sandbox.Dispose() }
    try {
      Remove-OwnedRegistryRoot
      $remaining = $realUser.OpenSubKey($registryRoot)
      $isolation.registryRootRemoved = $null -eq $remaining
      if ($null -ne $remaining) { $remaining.Dispose() }
    } finally {
      $realUser.Dispose()
      $safeHandle.Dispose()
    }
  }
}
if (-not $isolation.realRegistrationsUnchanged) { throw 'Real browser registrations changed during the isolated test.' }
$result.isolation = $isolation
$result | ConvertTo-Json -Depth 16 -Compress
