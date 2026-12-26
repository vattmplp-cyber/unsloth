# SPDX-License-Identifier: AGPL-3.0-only
# Install the backend wheel built from the matching local-memory feature commit.

[CmdletBinding()]
param(
    [string]$StudioHome = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($StudioHome)) {
    if (-not [string]::IsNullOrWhiteSpace($env:UNSLOTH_STUDIO_HOME)) {
        $StudioHome = $env:UNSLOTH_STUDIO_HOME.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:STUDIO_HOME)) {
        $StudioHome = $env:STUDIO_HOME.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:UNSLOTH_HOME)) {
        $StudioHome = Join-Path $env:UNSLOTH_HOME.Trim() "studio"
    } else {
        $StudioHome = Join-Path $env:USERPROFILE ".unsloth\studio"
    }
}

$VenvDir = Join-Path $StudioHome "unsloth_studio"
$Python = Join-Path $VenvDir "Scripts\python.exe"

if (-not (Test-Path -LiteralPath $Python -PathType Leaf)) {
    $legacyPython = Join-Path $StudioHome ".venv\Scripts\python.exe"
    if (Test-Path -LiteralPath $legacyPython -PathType Leaf) {
        $Python = $legacyPython
    }
}

if (-not (Test-Path -LiteralPath $Python -PathType Leaf)) {
    throw @"
Studio's local Python environment was not found.
Install the included Windows installer, launch Unsloth once and let first-run setup finish,
close Unsloth completely, then run this script again.
Expected interpreter: $Python
For a custom Studio home, use:
  .\apply-local-memory-wheel.ps1 -StudioHome 'C:\path\to\studio'
"@
}

$running = Get-Process -Name "unsloth-studio" -ErrorAction SilentlyContinue
if ($running) {
    throw "Close Unsloth Desktop completely (including the tray process) before applying the local backend."
}

$Wheels = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter "unsloth-*.whl" -File)
if ($Wheels.Count -ne 1) {
    throw "Expected exactly one unsloth-*.whl beside this script; found $($Wheels.Count)."
}
$Wheel = $Wheels[0].FullName

Write-Host "Studio home: $StudioHome"
Write-Host "Python:      $Python"
Write-Host "Backend:     $Wheel"
Write-Host "Installing the feature-branch backend without changing dependencies..."

& $Python -m pip install --no-deps --force-reinstall --disable-pip-version-check --no-warn-script-location $Wheel
if ($LASTEXITCODE -ne 0) {
    throw "pip failed to install the local-memory backend wheel (exit $LASTEXITCODE)."
}

$verify = @'
import pathlib
import sys
import studio

backend_root = pathlib.Path(studio.__file__).resolve().parent / "backend"
sys.path.insert(0, str(backend_root))
from core import memory_archive

print("memory_archive:", memory_archive.__file__)
print("backend root:", backend_root)
'@
& $Python -c $verify
if ($LASTEXITCODE -ne 0) {
    throw "The installed backend could not import memory_archive."
}

Write-Host ""
Write-Host "Local Memory backend installed successfully." -ForegroundColor Green
Write-Host "Your existing Studio data directory and conversations were not deleted."
Write-Host "You can now launch Unsloth Desktop."
