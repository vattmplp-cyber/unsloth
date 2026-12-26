# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

"""`unsloth run` must not re-exec itself forever when the studio venv is reached through a symlink."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from typer.testing import CliRunner


_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))


def _studio():
    from unsloth_cli.commands import studio as _studio_mod
    return _studio_mod


def _symlinked_venv(tmp_path):
    real = tmp_path / "disk2" / "unsloth_studio"
    real.mkdir(parents = True)
    home = tmp_path / "home"
    home.mkdir()
    link = home / "unsloth_studio"
    try:
        link.symlink_to(real, target_is_directory = True)
    except (OSError, NotImplementedError) as e:
        pytest.skip(f"symlinks unavailable here: {e}")
    return real, link


def test_resolved_prefix_counts_as_symlinked_venv(tmp_path, monkeypatch):
    studio_mod = _studio()
    real, link = _symlinked_venv(tmp_path)
    monkeypatch.setattr(sys, "prefix", str(real))
    assert studio_mod._running_in_studio_venv(link)
    assert not sys.prefix.startswith(str(link))


def test_link_prefix_counts_as_real_venv(tmp_path, monkeypatch):
    studio_mod = _studio()
    real, link = _symlinked_venv(tmp_path)
    monkeypatch.setattr(sys, "prefix", str(link))
    assert studio_mod._running_in_studio_venv(real)
    assert studio_mod._running_in_studio_venv(link)


def test_sibling_with_shared_name_prefix_is_not_the_venv(tmp_path, monkeypatch):
    studio_mod = _studio()
    venv = tmp_path / "unsloth_studio"
    sibling = tmp_path / "unsloth_studio2"
    venv.mkdir()
    sibling.mkdir()
    monkeypatch.setattr(sys, "prefix", str(sibling))
    assert not studio_mod._running_in_studio_venv(venv)


def test_prefix_inside_venv_and_unrelated_prefix(tmp_path, monkeypatch):
    studio_mod = _studio()
    venv = tmp_path / "unsloth_studio"
    (venv / "sub").mkdir(parents = True)
    monkeypatch.setattr(sys, "prefix", str(venv / "sub"))
    assert studio_mod._running_in_studio_venv(venv)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "elsewhere"))
    assert not studio_mod._running_in_studio_venv(venv)


def test_missing_paths_do_not_raise(tmp_path, monkeypatch):
    studio_mod = _studio()
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "gone" / "venv"))
    assert not studio_mod._running_in_studio_venv(tmp_path / "also_gone" / "unsloth_studio")


def test_symlink_loop_does_not_raise(tmp_path, monkeypatch):
    studio_mod = _studio()

    def _loop(self, *a, **k):
        raise RuntimeError(f"Symlink loop from {self!r}")

    monkeypatch.setattr(Path, "resolve", _loop)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "outer"))
    assert not studio_mod._running_in_studio_venv(tmp_path / "unsloth_studio")
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "unsloth_studio"))
    assert studio_mod._running_in_studio_venv(tmp_path / "unsloth_studio")


class _Execd(SystemExit):
    def __init__(self):
        super().__init__(0)


def _run_app(
    monkeypatch,
    *,
    prefix,
    guard_env = None,
    studio_home = None,
):
    """Drive run() up to its re-exec with a fake venv that the prefix is NOT inside."""
    import typer

    studio_mod = _studio()
    monkeypatch.setattr(sys, "prefix", prefix)
    if studio_home is not None:
        monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    fake_venv = (studio_home or Path("/fake/studio/venv")) / "unsloth_studio"
    fake_python = fake_venv / "bin" / "python"
    fake_bin = fake_python.parent / "unsloth"
    monkeypatch.setattr(studio_mod, "_studio_venv_python", lambda: fake_python)
    real_is_file = Path.is_file
    monkeypatch.setattr(
        Path, "is_file", lambda self: True if str(self) == str(fake_bin) else real_is_file(self)
    )
    from unsloth_cli import _tool_policy as _tp_mod

    monkeypatch.setattr(_tp_mod, "resolve_tool_policy", lambda host, flag, yes, silent: False)
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(studio_mod.platform, "system", lambda: "Linux")
    execs = []

    def fake_execvp(file, argv):
        execs.append((list(argv), os.environ.get(studio_mod._STUDIO_REEXEC_ENV)))
        raise _Execd()

    monkeypatch.setattr(studio_mod.os, "execvp", fake_execvp)
    if guard_env is None:
        monkeypatch.delenv(studio_mod._STUDIO_REEXEC_ENV, raising = False)
    else:
        monkeypatch.setenv(studio_mod._STUDIO_REEXEC_ENV, guard_env)
    app = typer.Typer()
    app.command(context_settings = {"allow_extra_args": True, "ignore_unknown_options": True})(
        studio_mod.run
    )
    result = CliRunner().invoke(app, ["--model", "unsloth/Qwen3-1.7B-GGUF"], catch_exceptions = True)
    return studio_mod, result, execs


def test_reexec_marks_the_child(monkeypatch):
    studio_mod, result, execs = _run_app(monkeypatch, prefix = "/nonexistent/outer/venv")
    assert len(execs) == 1, result.output
    argv, guard = execs[0]
    assert argv[argv.index("studio") + 1] == "run"
    assert guard == "1", "the re-exec'd child must see the marker"
    assert studio_mod._STUDIO_REEXEC_ENV not in os.environ, "the parent must not keep it"


def test_marked_child_outside_the_venv_stops_instead_of_looping(monkeypatch):
    studio_mod, result, execs = _run_app(
        monkeypatch, prefix = "/nonexistent/outer/venv", guard_env = "1"
    )
    assert execs == [], "a marked child must not re-exec again"
    assert result.exit_code == 1
    assert "not re-launching again" in result.output
    assert studio_mod._STUDIO_REEXEC_ENV not in os.environ


_posix_exec_only = pytest.mark.skipif(os.name == "nt", reason = "POSIX exec branch")


@_posix_exec_only
def test_unlinked_venv_still_execs_the_console_script(monkeypatch):
    _, result, execs = _run_app(monkeypatch, prefix = "/nonexistent/outer/venv")
    assert len(execs) == 1, result.output
    assert execs[0][0][0] == "/fake/studio/venv/unsloth_studio/bin/unsloth"


@_posix_exec_only
def test_symlinked_venv_execs_through_the_linked_interpreter(tmp_path, monkeypatch):
    studio_mod = _studio()
    real, link = _symlinked_venv(tmp_path)
    _, result, execs = _run_app(
        monkeypatch, prefix = "/nonexistent/outer/venv", studio_home = link.parent
    )
    assert len(execs) == 1, result.output
    argv = execs[0][0]
    assert argv[:3] == [str(link / "bin" / "python"), "-c", studio_mod._WINDOWS_CLI_ENTRYPOINT]
    assert argv[3:5] == ["studio", "run"]


def test_find_run_py_prefers_managed_venv_when_launcher_is_outside_it(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    managed_site = studio_home / "unsloth_studio" / "Lib" / "site-packages"
    managed_run = managed_site / "studio" / "backend" / "run.py"
    managed_run.parent.mkdir(parents = True)
    managed_run.write_text("# managed backend\\n", encoding = "utf-8")

    uv_site = tmp_path / "uv" / "python" / "Lib" / "site-packages"
    global_run = uv_site / "studio" / "backend" / "run.py"
    global_run.parent.mkdir(parents = True)
    global_run.write_text("# unrelated launcher backend\\n", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod, "_PACKAGE_ROOT", uv_site)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "uv" / "python"))

    assert studio_mod._find_run_py() == managed_run


def test_find_frontend_dist_prefers_managed_venv_when_launcher_is_outside_it(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    managed_dist = (
        studio_home / "unsloth_studio" / "Lib" / "site-packages"
        / "studio" / "frontend" / "dist"
    )
    global_dist = (
        tmp_path / "uv" / "python" / "Lib" / "site-packages"
        / "studio" / "frontend" / "dist"
    )
    for dist in (managed_dist, global_dist):
        dist.mkdir(parents = True)
        (dist / "index.html").write_text("<!doctype html>", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod, "_PACKAGE_ROOT", global_dist.parents[2])
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "uv" / "python"))

    assert studio_mod._find_frontend_dist() == managed_dist


def test_find_run_py_keeps_current_package_when_already_in_managed_venv(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    venv = studio_home / "unsloth_studio"
    managed_site = venv / "Lib" / "site-packages"
    package_run = managed_site / "studio" / "backend" / "run.py"
    package_run.parent.mkdir(parents = True)
    package_run.write_text("# active venv backend\\n", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod, "_PACKAGE_ROOT", managed_site)
    monkeypatch.setattr(sys, "prefix", str(venv))

    assert studio_mod._find_run_py() == package_run

def test_find_run_py_does_not_fall_back_to_unrelated_global_wheel(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    uv_site = tmp_path / "uv" / "python" / "Lib" / "site-packages"
    global_run = uv_site / "studio" / "backend" / "run.py"
    global_run.parent.mkdir(parents = True)
    global_run.write_text("# unrelated global backend\\n", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod, "_PACKAGE_ROOT", uv_site)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "uv" / "python"))

    assert studio_mod._find_run_py() is None

def test_managed_venv_selection_prefers_complete_new_layout(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    new_base = studio_home / "unsloth_studio"
    old_base = studio_home / ".venv"
    for base in (new_base, old_base):
        scripts = base / "Scripts"
        scripts.mkdir(parents = True)
        (scripts / "python.exe").write_text("", encoding = "utf-8")
        (scripts / "unsloth.exe").write_text("", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod.platform, "system", lambda: "Windows")

    assert studio_mod._managed_studio_venv_dir() == new_base


def test_managed_venv_selection_matches_tauri_package_fallback(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    new_base = studio_home / "unsloth_studio"
    old_base = studio_home / ".venv"
    for base in (new_base, old_base):
        scripts = base / "Scripts"
        scripts.mkdir(parents = True)
        (scripts / "python.exe").write_text("", encoding = "utf-8")

    old_site = old_base / "Lib" / "site-packages"
    (old_site / "unsloth_cli").mkdir(parents = True)

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod.platform, "system", lambda: "Windows")

    assert studio_mod._managed_studio_venv_dir() == old_base


def test_managed_venv_selection_prefers_complete_legacy_over_partial_new(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    new_base = studio_home / "unsloth_studio"
    old_base = studio_home / ".venv"
    (new_base / "Scripts").mkdir(parents = True)
    (new_base / "Scripts" / "python.exe").write_text("", encoding = "utf-8")
    old_scripts = old_base / "Scripts"
    old_scripts.mkdir(parents = True)
    (old_scripts / "python.exe").write_text("", encoding = "utf-8")
    (old_scripts / "unsloth.exe").write_text("", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod.platform, "system", lambda: "Windows")

    assert studio_mod._managed_studio_venv_dir() == old_base

def test_find_run_py_ignores_global_pythonpath_even_when_sys_prefix_is_managed(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    venv = studio_home / "unsloth_studio"
    managed_site = venv / "Lib" / "site-packages"
    managed_run = managed_site / "studio" / "backend" / "run.py"
    managed_run.parent.mkdir(parents = True)
    managed_run.write_text("# managed venv backend\\n", encoding = "utf-8")

    uv_site = tmp_path / "uv" / "python" / "Lib" / "site-packages"
    global_run = uv_site / "studio" / "backend" / "run.py"
    global_run.parent.mkdir(parents = True)
    global_run.write_text("# inherited PYTHONPATH backend\\n", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod, "_PACKAGE_ROOT", uv_site)
    # sys.prefix is correct, but unsloth_cli itself was imported from the global Python.
    monkeypatch.setattr(sys, "prefix", str(venv))

    assert studio_mod._find_run_py() == managed_run

def test_find_frontend_dist_ignores_global_pythonpath_even_when_prefix_is_managed(tmp_path, monkeypatch):
    studio_mod = _studio()
    studio_home = tmp_path / "studio-home"
    venv = studio_home / "unsloth_studio"
    managed_dist = (
        venv / "Lib" / "site-packages" / "studio" / "frontend" / "dist"
    )
    global_dist = (
        tmp_path / "uv" / "python" / "Lib" / "site-packages"
        / "studio" / "frontend" / "dist"
    )
    for dist in (managed_dist, global_dist):
        dist.mkdir(parents = True)
        (dist / "index.html").write_text("<!doctype html>", encoding = "utf-8")

    monkeypatch.setattr(studio_mod, "STUDIO_HOME", studio_home)
    monkeypatch.setattr(studio_mod, "_PACKAGE_ROOT", global_dist.parents[2])
    monkeypatch.setattr(sys, "prefix", str(venv))

    assert studio_mod._find_frontend_dist() == managed_dist
