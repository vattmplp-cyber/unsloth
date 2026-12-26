# SPDX-License-Identifier: AGPL-3.0-only
# Install the backend wheel built from the matching local-memory feature commit.

[CmdletBinding()]
param(
    [string]$StudioHome = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($StudioHome)) {
    # Match studio_home.rs exactly: Tauri uses this pointer, otherwise ~/.unsloth/studio.
    # Shell env overrides do not change the install root selected by the Desktop app.
    $desktopHomePointer = Join-Path $env:USERPROFILE ".unsloth\desktop_studio_home"
    $selectedHome = $null
    if (Test-Path -LiteralPath $desktopHomePointer -PathType Leaf) {
        $selectedHome = (Get-Content -LiteralPath $desktopHomePointer -Raw -ErrorAction Stop).Trim()
    }
    if (-not [string]::IsNullOrWhiteSpace($selectedHome) -and [System.IO.Path]::IsPathRooted($selectedHome)) {
        $StudioHome = $selectedHome
    } else {
        $StudioHome = Join-Path $env:USERPROFILE ".unsloth\studio"
    }
}

$VenvCandidates = @(
    (Join-Path $StudioHome "unsloth_studio"),
    (Join-Path $StudioHome ".venv")
)
$SelectedVenv = $null

# Pass 1: same as find_unsloth_binary_in_studio_dir() in Tauri.
foreach ($candidate in $VenvCandidates) {
    $candidatePython = Join-Path $candidate "Scripts\python.exe"
    $candidateLauncher = Join-Path $candidate "Scripts\unsloth.exe"
    if ((Test-Path -LiteralPath $candidatePython -PathType Leaf) -and
        (Test-Path -LiteralPath $candidateLauncher -PathType Leaf)) {
        $SelectedVenv = $candidate
        break
    }
}

# Pass 2: Application Control may block the launcher stub; Tauri uses the first
# interpreter whose site-packages contains unsloth_cli or an Unsloth dist-info.
if (-not $SelectedVenv) {
    foreach ($candidate in $VenvCandidates) {
        $candidatePython = Join-Path $candidate "Scripts\python.exe"
        if (-not (Test-Path -LiteralPath $candidatePython -PathType Leaf)) { continue }
        $sitePackages = Join-Path $candidate "Lib\site-packages"
        $hasCliPackage = Test-Path -LiteralPath (Join-Path $sitePackages "unsloth_cli") -PathType Container
        if (-not $hasCliPackage -and (Test-Path -LiteralPath $sitePackages -PathType Container)) {
            $cliDistributions = @(Get-ChildItem -LiteralPath $sitePackages -Directory -Filter "unsloth-*.dist-info" -ErrorAction SilentlyContinue)
            $hasCliPackage = $cliDistributions.Count -gt 0
        }
        if ($hasCliPackage) {
            $SelectedVenv = $candidate
            break
        }
    }
}

# Pass 3: match Tauri's final interpreter-only fallback.
if (-not $SelectedVenv) {
    foreach ($candidate in $VenvCandidates) {
        $candidatePython = Join-Path $candidate "Scripts\python.exe"
        if (Test-Path -LiteralPath $candidatePython -PathType Leaf) {
            $SelectedVenv = $candidate
            break
        }
    }
}

# Pass 4: match Tauri's launcher-only fallback; the installer will then report the missing Python.
if (-not $SelectedVenv) {
    foreach ($candidate in $VenvCandidates) {
        $candidateLauncher = Join-Path $candidate "Scripts\unsloth.exe"
        if (Test-Path -LiteralPath $candidateLauncher -PathType Leaf) {
            $SelectedVenv = $candidate
            break
        }
    }
}

if (-not $SelectedVenv) {
    $SelectedVenv = $VenvCandidates[0]
}
$VenvDir = $SelectedVenv
$Python = Join-Path $VenvDir "Scripts\python.exe"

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
import inspect
import os
import pathlib
import sys
import studio
from studio import install_manifest

expected_venv = pathlib.Path(os.environ["UNSLOTH_EXPECTED_STUDIO_VENV"]).resolve()
actual_prefix = pathlib.Path(sys.prefix).resolve()
if os.path.normcase(str(actual_prefix)) != os.path.normcase(str(expected_venv)):
    raise SystemExit(
        f"Wrong Python environment: expected venv {expected_venv}, "
        f"but this interpreter uses sys.prefix={actual_prefix} and sys.executable={sys.executable}"
    )

studio_package = pathlib.Path(studio.__file__).resolve().parent
expected_site_packages = expected_venv / "Lib" / "site-packages"
try:
    studio_package.relative_to(expected_site_packages)
except ValueError:
    raise SystemExit(
        f"Wrong Studio package imported: expected it under {expected_site_packages}, "
        f"got {studio_package}"
    )

backend_root = studio_package / "backend"
sys.path.insert(0, str(backend_root))
from core import memory_archive
from models.providers import ProviderReasoningConfig
from routes import settings as settings_routes

expected_settings_routes = (backend_root / "routes" / "settings.py").resolve()
actual_settings_routes = pathlib.Path(inspect.getfile(settings_routes)).resolve()
if actual_settings_routes != expected_settings_routes:
    raise SystemExit(
        f"Wrong History Archive routes module loaded: expected {expected_settings_routes}, "
        f"got {actual_settings_routes}"
    )

expected_archive = (backend_root / "core" / "memory_archive.py").resolve()
actual_archive = pathlib.Path(inspect.getfile(memory_archive)).resolve()
if actual_archive != expected_archive:
    raise SystemExit(
        f"Wrong History Archive module loaded: expected {expected_archive}, got {actual_archive}"
    )

expected_provider_models = (backend_root / "models" / "providers.py").resolve()
actual_provider_models = pathlib.Path(inspect.getfile(ProviderReasoningConfig)).resolve()
if actual_provider_models != expected_provider_models:
    raise SystemExit(
        f"Wrong provider schema loaded: expected {expected_provider_models}, got {actual_provider_models}"
    )
if "reasoning_effort_levels" not in ProviderReasoningConfig.model_fields:
    raise SystemExit(
        "The installed backend is too old: ProviderReasoningConfig does not support "
        "reasoning_effort_levels. Install the matching feature-branch wheel."
    )
probe = ProviderReasoningConfig.model_validate({
    "enabled": True,
    "style": "reasoning_effort",
    "reasoning_effort_levels": ["none", "minimal", "medium", "high"],
})
if probe.reasoning_effort_levels != ["none", "minimal", "medium", "high"]:
    raise SystemExit("The installed backend did not preserve custom reasoning effort levels.")

account_route_paths = {
    getattr(route, "path", "")
    for route in settings_routes._account_settings_router.routes
}
if "/history-archive/settings" not in account_route_paths:
    raise SystemExit(
        "The installed backend is missing the History Archive route on _account_settings_router."
    )

settings_source = (backend_root / "routes" / "settings.py").read_text(encoding="utf-8")
if "router.include_router(_account_settings_router)" not in settings_source:
    raise SystemExit("The main settings router does not include _account_settings_router.")

main_source = (backend_root / "main.py").read_text(encoding="utf-8")
if 'app.include_router(settings_router, prefix = "/api/settings"' not in main_source:
    raise SystemExit("The main FastAPI app does not mount settings.router at /api/settings.")

# The feature wheel can carry a newer requirements tree than the Desktop bundle.
# Refresh the manifest digests only when the target venv already satisfies every boot dependency.
requirements_root = install_manifest.installed_requirements_root(expected_venv)
if requirements_root is None:
    requirements_root = install_manifest.requirements_root()
boot_requirements = requirements_root / install_manifest.BOOT_REQUIREMENT_FILE
missing_packages = install_manifest.missing_requirements(boot_requirements)
if missing_packages:
    raise SystemExit(
        "The local feature wheel is installed, but required packages are missing or incompatible: "
        + ", ".join(missing_packages)
        + ". Run the normal Studio dependency repair before applying this wheel."
    )

# Update package_version and requirement_files together under the manifest lock and atomic replace.
manifest_version = install_manifest.sync_installed_package_version(
    expected_venv,
    package_name="unsloth",
    req_root=requirements_root,
)
if not manifest_version:
    missing_packages = install_manifest.missing_requirements(boot_requirements)
    if missing_packages:
        raise SystemExit(
            "The local feature wheel is installed, but required packages are missing or incompatible: "
            + ", ".join(missing_packages)
            + ". Run the normal Studio dependency repair before applying this wheel."
        )
    raise SystemExit(
        "Could not synchronize the existing install manifest to the locally installed "
        "Unsloth package and its requirement digests. Check package metadata and the install manifest."
    )
install_state = install_manifest.verify_install(root=expected_venv)
if not install_state["ok"]:
    missing_after_sync = install_state.get("missing") or []
    if missing_after_sync:
        raise SystemExit(
            "The local feature wheel is installed, but required packages are missing or incompatible: "
            + ", ".join(missing_after_sync)
            + ". Run the normal Studio dependency repair before applying this wheel."
        )
    raise SystemExit(
        "The local feature wheel is installed, but the managed environment is not complete: "
        f"{install_state.get('reason')}. The local wheel was not reconciled against PyPI."
    )

print("Manifest package version:", manifest_version)
print("Manifest requirement digests: synchronized")
print("Python executable:", sys.executable)
print("Python prefix:", actual_prefix)
print("Studio package:", studio_package)
print("memory_archive:", actual_archive)
print("provider schema:", actual_provider_models)
print("History Archive route:", "/api/settings/history-archive/settings")
print("Custom reasoning effort levels: supported")
print("backend root:", backend_root)
'@
$previousExpectedVenv = $env:UNSLOTH_EXPECTED_STUDIO_VENV
try {
    $env:UNSLOTH_EXPECTED_STUDIO_VENV = (Resolve-Path -LiteralPath $VenvDir).Path
    $verify | & $Python -
    $verifyExitCode = $LASTEXITCODE
} finally {
    if ($null -eq $previousExpectedVenv) {
        Remove-Item Env:UNSLOTH_EXPECTED_STUDIO_VENV -ErrorAction SilentlyContinue
    } else {
        $env:UNSLOTH_EXPECTED_STUDIO_VENV = $previousExpectedVenv
    }
}
if ($verifyExitCode -ne 0) {
    throw "The installed backend failed History Archive/custom reasoning feature verification (exit $verifyExitCode)."
}

Write-Host ""
Write-Host "Local Memory backend installed successfully." -ForegroundColor Green
Write-Host "Install manifest package_version matches the local wheel; startup won't treat it as stale."
Write-Host "Your existing Studio data directory and conversations were not deleted."
Write-Host "You can now launch Unsloth Desktop."
