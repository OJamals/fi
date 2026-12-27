# Install a test-signed copy of the Microsoft Store package, launch it and check commands inside the package.
# Run in elevated Windows PowerShell 5.1 on a disposable computer. The Store signs the uploaded package itself.
param(
  [Parameter(Mandatory)][string]$Package,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$ReportDirectory,
  [int]$TimeoutSeconds = 600
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$identity = 'omarjam.fiDesktop'
$publisher = 'CN=42F93F03-9CDC-4315-ACB9-691595BE61BB'
$family = 'omarjam.fiDesktop_g74mb38dnawtt'
$data = Join-Path $env:USERPROFILE '.fi-store'
# Windows shows a package's new AppData files to other programs only at this path.
$redirectedInstallerData = Join-Path $env:LOCALAPPDATA "Packages\$family\LocalCache\Roaming\fi"
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('fi-store-' + [Guid]::NewGuid().ToString('N'))
$certificate = $null
$installed = $null
# One run reports every mismatch; only a step that later checks need stops it.
$failures = New-Object System.Collections.Generic.List[string]

function Add-Failure([string]$Message) {
  $failures.Add($Message)
  Write-Host "FAILED: $Message"
}
function Assert-Equal($Actual, $Expected, [string]$Name) {
  if ($Actual -cne $Expected) { Add-Failure "$Name is '$Actual', expected '$Expected'" }
}
function Get-PackageProcess {
  Get-CimInstance Win32_Process -Filter "Name='fi.exe'" | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installed.InstallLocation, [StringComparison]::OrdinalIgnoreCase)
  }
}

# Cleanup deletes the installation and its data, so a computer that already has either is refused.
if (Get-AppxPackage -Name $identity) { throw 'Store check: fi Desktop is already installed from the Store' }
if (Test-Path -LiteralPath $data) { throw "Store check: $data already exists" }
New-Item -ItemType Directory -Force -Path $scratch, $ReportDirectory | Out-Null
# Commands started inside the package have another working directory.
$ReportDirectory = (Resolve-Path -LiteralPath $ReportDirectory).Path

try {
  $signed = Join-Path $scratch 'fi-store-test.appx'
  Copy-Item -LiteralPath $Package -Destination $signed
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Sort-Object { [Version]$_.Directory.Parent.Name } | Select-Object -Last 1
  if (-not $signtool) { throw 'Store check: the Windows SDK signtool.exe is missing' }
  $certificate = New-SelfSignedCertificate -Type Custom -Subject $publisher -KeyUsage DigitalSignature `
    -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddDays(1) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  $public = Join-Path $scratch 'fi-store-test.cer'
  Export-Certificate -Cert $certificate -FilePath $public | Out-Null
  Import-Certificate -FilePath $public -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
  & $signtool.FullName sign /fd SHA256 /sha1 $certificate.Thumbprint /s My $signed | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "Store check: signtool exited with $LASTEXITCODE" }

  Add-AppxPackage -Path $signed
  $installed = Get-AppxPackage -Name $identity
  if (-not $installed) { throw 'Store check: Windows did not register the package' }
  Assert-Equal $installed.PackageFamilyName $family 'package family'
  Assert-Equal $installed.Publisher $publisher 'publisher'
  Assert-Equal ([string]$installed.Version) "$Version.0" 'version'
  $manifest = (Get-AppxPackageManifest -Package $installed.PackageFullName).Package
  Assert-Equal $manifest.Properties.DisplayName 'fi Desktop' 'display name'
  Assert-Equal $manifest.Properties.PublisherDisplayName 'omarjam' 'publisher display name'
  $resources = Join-Path $installed.InstallLocation 'app\resources'
  if (Test-Path -LiteralPath (Join-Path $resources 'app-update.yml')) { Add-Failure 'the package contains an updater feed' }

  Start-Process explorer.exe "shell:AppsFolder\$family!fi"
  $started = Get-Date
  $deadline = $started.AddSeconds($TimeoutSeconds)
  $listening = @()
  $appeared = $false
  $relaunched = $false
  do {
    Start-Sleep -Seconds 2
    $processes = @(Get-PackageProcess)
    if ($processes.Count -gt 0) { $appeared = $true }
    if (-not $appeared -and -not $relaunched -and (Get-Date) -gt $started.AddSeconds(60)) {
      # A computer without an interactive shell ignores AppsFolder. This starts the same application entry.
      Write-Warning 'Start menu activation started nothing; starting fi inside the package instead'
      $relaunched = $true
      Invoke-CommandInDesktopPackage -PackageFamilyName $family -AppId 'fi' -PreventBreakaway `
        -Command (Join-Path $installed.InstallLocation 'app\fi.exe')
    }
    $ids = @($processes | ForEach-Object { $_.ProcessId })
    $listening = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess })
  } until ($listening.Count -gt 0 -or (Get-Date) -gt $deadline)
  $processes | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json |
    Set-Content -LiteralPath (Join-Path $ReportDirectory 'processes.json')
  if (-not $appeared) { Add-Failure 'Windows never started fi.exe from the package' }
  elseif ($listening.Count -eq 0) { Add-Failure "fi ran but opened no local service within $TimeoutSeconds seconds" }
  else { Write-Host "fi opened its local service after $([int]((Get-Date) - $started).TotalSeconds) seconds" }
  # A startup failure after the service opens ends the process or writes a crash report.
  Start-Sleep -Seconds 15
  if ($appeared -and @(Get-PackageProcess).Count -eq 0) { Add-Failure 'fi exited after starting' }
  if (-not (Test-Path -LiteralPath (Join-Path $data 'harness'))) { Add-Failure "fi did not create its data in $data" }
  if (Test-Path -LiteralPath (Join-Path $data 'harness\chrome-connector')) { Add-Failure 'fi set up the Chrome connector' }
  # Electron may create the default directory before fi selects another one; files there mean fi used it.
  if (@(Get-ChildItem -LiteralPath $redirectedInstallerData -Recurse -File -ErrorAction SilentlyContinue).Count -gt 0) {
    Add-Failure "fi wrote to the installer's data directory"
  }
  $crashes = @(Get-ChildItem -LiteralPath $data -Recurse -Filter 'crash-*.log' -ErrorAction SilentlyContinue)
  if ($crashes.Count -gt 0) { Add-Failure "fi wrote $($crashes[0].Name)" }

  $probe = Join-Path $scratch 'probe.mjs'
  Copy-Item -LiteralPath (Join-Path (Split-Path $PSScriptRoot -Parent) 'tests\fixtures\windows-store-command.mjs') -Destination $probe
  $result = Join-Path $ReportDirectory 'commands.json'
  $launcher = Join-Path $scratch 'probe.cmd'
  $executable = Join-Path $installed.InstallLocation 'app\fi.exe'
  Set-Content -LiteralPath $launcher -Encoding ASCII -Value @(
    '@echo off', 'set ELECTRON_RUN_AS_NODE=1', "`"$executable`" `"$probe`" `"$resources`" `"$result`" > `"$scratch\probe.log`" 2>&1")
  Invoke-CommandInDesktopPackage -PackageFamilyName $family -AppId 'fi' -Command $env:ComSpec -Args "/d /c `"$launcher`"" -PreventBreakaway
  $deadline = (Get-Date).AddSeconds(120)
  while (-not (Test-Path -LiteralPath $result) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 1 }
  if (Test-Path -LiteralPath "$scratch\probe.log") { Get-Content -LiteralPath "$scratch\probe.log" | Out-Host }
  if (-not (Test-Path -LiteralPath $result)) { throw 'Store check: the command check returned no report' }
  Start-Sleep -Seconds 1
  $text = Get-Content -LiteralPath $result -Raw
  $text | Out-Host
  $report = $text | ConvertFrom-Json
  # These two observations support the README's description of agent commands.
  $redirected = Join-Path $env:LOCALAPPDATA "Packages\$family\LocalCache\Roaming\fi-store-check\probe.txt"
  Assert-Equal (Test-Path -LiteralPath (Join-Path $env:APPDATA 'fi-store-check')) $false 'AppData write visible outside the package'
  Assert-Equal (Test-Path -LiteralPath $redirected) $true 'AppData write redirected to the package'
  Assert-Equal (Test-Path -LiteralPath 'HKCU:\Software\fi-store-check') $false 'registry write visible outside the package'
  if ($report.PSObject.Properties['error']) { throw "Store check: $($report.error)" }
  Assert-Equal $report.shell.exitCode 0 'confined shell exit code'
  Assert-Equal (($report.shell.stdout -split "`r?`n") -join ',') 'inside=written,outside=denied,data=readable' 'confined shell access'
  Assert-Equal $report.escaped $false 'write outside the workspace'
  Assert-Equal $report.bundledNode.exitCode 0 'confined bundled Node exit code'
  Assert-Equal $report.bundledNode.stdout $report.node 'confined bundled Node version'
  if ($failures.Count -gt 0) { throw "Store check: $($failures.Count) failure(s): $($failures -join '; ')" }
  Write-Host "Store check: fi Desktop $Version installed, started and ran confined commands"
} finally {
  $logs = Join-Path $data 'logs'
  if (Test-Path -LiteralPath $logs) { Copy-Item -LiteralPath $logs -Destination $ReportDirectory -Recurse -Force }
  if ($installed) {
    Get-PackageProcess | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
    Remove-AppxPackage -Package $installed.PackageFullName -ErrorAction Continue
  }
  if ($certificate) {
    foreach ($store in 'Cert:\LocalMachine\TrustedPeople', 'Cert:\CurrentUser\My') {
      Remove-Item -LiteralPath (Join-Path $store $certificate.Thumbprint) -ErrorAction SilentlyContinue
    }
  }
  # Removing the package deletes its redirected browser data; its home directory needs this cleanup.
  foreach ($directory in $data, $scratch) { Remove-Item -LiteralPath $directory -Recurse -Force -ErrorAction SilentlyContinue }
}
