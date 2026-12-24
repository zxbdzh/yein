param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^\d+\.\d+\.\d+$')]
  [string]$Version
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$distRoot = Join-Path $repoRoot 'dist'
$target = Join-Path $distRoot "yein-$Version-chromium.zip"
$source = Join-Path $repoRoot ".output/yein-$Version-chrome.zip"
$startedAt = Get-Date

Push-Location $repoRoot
try {
  pnpm typecheck
  if ($LASTEXITCODE -ne 0) { throw 'typecheck failed' }
  pnpm lint
  if ($LASTEXITCODE -ne 0) { throw 'lint failed' }
  pnpm test --coverage
  if ($LASTEXITCODE -ne 0) { throw 'unit tests failed' }
  pnpm build
  if ($LASTEXITCODE -ne 0) { throw 'build failed' }
  pnpm test:e2e
  if ($LASTEXITCODE -ne 0) { throw 'e2e tests failed' }
  pnpm zip
  if ($LASTEXITCODE -ne 0) { throw 'zip failed' }

  New-Item -ItemType Directory -Force -Path $distRoot | Out-Null
  # 只接受本次构建的指定版本，避免把旧版或其他浏览器的包当成发行包。
  if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or (Get-Item -LiteralPath $source).LastWriteTime -lt $startedAt) {
    throw "WXT did not produce a new archive at $source"
  }

  Copy-Item -LiteralPath $source -Destination $target -Force
  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($target)
    try {
      $hash = [System.BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
      $stream.Dispose()
    }
  } finally {
    $sha256.Dispose()
  }
  Set-Content -LiteralPath "$target.sha256" -Value "$hash  $(Split-Path $target -Leaf)" -Encoding ascii
} finally {
  Pop-Location
}
