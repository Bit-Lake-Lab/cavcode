# CavCode installer for Windows: https://cavchat.bitlakelab.com/code
# CavCode is built on opencode (https://opencode.ai); this script follows the shape of opencode's installer.
#
#   irm https://cavchat.bitlakelab.com/code/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://cavchat.bitlakelab.com/code/install.ps1))) -Version 0.1.0
#
# Environment: CAVCODE_INSTALL_DIR (default %USERPROFILE%\.cavcode\bin), CAVCODE_API_URL, CAVCODE_VERSION.
# Errors are thrown, never `exit`: under `irm | iex` an exit would close the user's window.
param(
  [string]$Version = $env:CAVCODE_VERSION,
  [switch]$NoModifyPath
)

# `irm | iex` runs this in the caller's scope: everything below runs in a child scope so the preferences and variables
# it sets do not stay behind in the user's PowerShell session.
& {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$api = if ($env:CAVCODE_API_URL) { $env:CAVCODE_API_URL.TrimEnd('/') } else { 'https://cavchat-api.bitlakelab.com' }
$installDir = if ($env:CAVCODE_INSTALL_DIR) { $env:CAVCODE_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.cavcode\bin' }

$arch = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
if ($arch -ne 'AMD64' -and $arch -ne 'ARM64') { throw "CavCode needs 64-bit Windows (this is $arch)." }
if ($arch -eq 'ARM64') { Write-Host 'Windows on Arm: installing the x64 build, which runs under emulation.' }

if (-not $Version) {
  try { $release = Invoke-RestMethod -UseBasicParsing -Uri "$api/v1/products/cavcode/releases/latest" }
  catch { throw "Could not reach the CavCode release server: $($_.Exception.Message)" }
  $Version = $release.version
  if (-not $Version) { throw 'The release server did not say which version is the latest.' }
}
$Version = $Version.TrimStart('v')

$file = "cavcode-$Version-windows-x64.zip"
$base = "$api/v1/products/cavcode/releases/$Version"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("cavcode-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  Write-Host "Installing CavCode $Version (windows-x64)"
  try { $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS").Content }
  catch { throw "CavCode $Version was not found." }
  if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
  $line = ($sums -split "`n") | Where-Object { $_ -match "^\s*([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($file))\s*$" } | Select-Object -First 1
  if (-not $line) { throw "CavCode $Version has no build for windows-x64." }
  $expected = ($line.Trim() -split '\s+')[0].ToLower()

  $archive = Join-Path $tmp $file
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $archive
  $actual = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLower()
  if ($actual -ne $expected) { throw 'The download is corrupted (checksum mismatch); try again.' }

  $extract = Join-Path $tmp 'extract'
  Expand-Archive -Path $archive -DestinationPath $extract -Force
  if (-not (Test-Path (Join-Path $extract 'cavcode.exe'))) { throw 'The archive does not contain cavcode.exe.' }

  New-Item -ItemType Directory -Force -Path $installDir | Out-Null
  # A running model runtime or p2p engine is left alone (CavChat or remote access may be using it): its exe is renamed
  # below, not overwritten; the runtime stops by itself once idle and the engine with remote access, and the next start
  # uses the new one.
  foreach ($name in @('cavcode.exe', 'cavs-mesh.exe', 'cavchat-p2p.exe')) {
    $source = Join-Path $extract $name
    if (-not (Test-Path $source)) { continue }
    $target = Join-Path $installDir $name
    # A running exe cannot be overwritten but can be renamed; CavCode deletes the .old copy on its next start.
    if (Test-Path $target) {
      Remove-Item "$target.old" -Force -ErrorAction SilentlyContinue
      Move-Item -Force $target "$target.old"
    }
    Copy-Item $source $target
    Unblock-File $target -ErrorAction SilentlyContinue
  }
  foreach ($doc in @('LICENSE', 'LICENSE.opencode', 'NOTICE')) {
    $source = Join-Path $extract $doc
    if (Test-Path $source) { Copy-Item -Force $source (Join-Path $installDir $doc) }
  }

  $exe = Join-Path $installDir 'cavcode.exe'
  & $exe --version | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'The installed cavcode.exe does not start on this computer.' }

  $onPath = ($env:Path -split ';') -contains $installDir
  if (-not $NoModifyPath -and -not $onPath) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = if ($userPath) { $userPath -split ';' | Where-Object { $_ } } else { @() }
    if ($entries -notcontains $installDir) {
      [Environment]::SetEnvironmentVariable('Path', (($entries + $installDir) -join ';'), 'User')
      Write-Host "Added $installDir to your user PATH."
    }
  }
  # `irm | iex` runs in this window's session: putting the folder first on its PATH makes `cavcode` work here at once.
  # Windows lets no installer change the PATH of other windows that are already open.
  if (-not $NoModifyPath) {
    $env:Path = (@($installDir) + (($env:Path -split ';') | Where-Object { $_ -and $_ -ne $installDir })) -join ';'
  }

  Write-Host ''
  Write-Host "CavCode $Version is installed in $installDir"
  if ($NoModifyPath -and -not $onPath) { Write-Host "Run: $exe" }
  elseif ($NoModifyPath) { Write-Host 'Run: cavcode' }
  else { Write-Host 'Run: cavcode   (in this window now; other windows that were already open need to be reopened)' }
  Write-Host 'Windows may warn that cavcode.exe is from an unknown publisher: CavCode is not code-signed yet.'
  Write-Host 'CavCode is built on opencode (https://opencode.ai). Docs: https://cavchat.bitlakelab.com/code/docs'
}
finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
}
