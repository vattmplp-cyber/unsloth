# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

from __future__ import annotations

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "scripts" / "apply-local-memory-wheel.ps1"


def _embedded_verification() -> str:
    source = SCRIPT.read_text(encoding="utf-8-sig")
    marker = "$verify = @'"
    start_marker = source.find(marker)
    assert start_marker >= 0, "PowerShell installer has no embedded Python verification block"
    start = source.find("\n", start_marker) + 1
    end = source.find("\n'@\n$previousExpectedVenv", start)
    assert end >= start, "Could not locate the end of the embedded verification block"
    return source[start:end]


def test_apply_script_compiles_and_checks_dependencies_before_manifest_sync():
    verification = _embedded_verification()
    parsed = ast.parse(verification)

    assert "install_manifest.missing_requirements(boot_requirements)" in verification
    assert "required packages are missing or incompatible:" in verification
    assert "install_manifest.sync_installed_package_version(" in verification
    assert "req_root=requirements_root" in verification
    assert "install_manifest.verify_install(root=expected_venv)" in verification

    sync_calls = [
        node
        for node in ast.walk(parsed)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "sync_installed_package_version"
    ]
    assert len(sync_calls) == 1
    assert any(keyword.arg == "req_root" for keyword in sync_calls[0].keywords)
