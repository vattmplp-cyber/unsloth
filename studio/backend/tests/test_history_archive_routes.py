# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_BACKEND_DIR = str(Path(__file__).resolve().parent.parent)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

import routes.settings as settings_route
from core import memory_archive


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(settings_route.router, prefix="/api/settings")
    app.dependency_overrides[settings_route.get_current_subject] = lambda: "admin"
    app.dependency_overrides[settings_route._require_ui_session] = lambda: None
    return TestClient(app, raise_server_exceptions=False)


def test_history_archive_export_is_a_named_utf8_json_attachment(client, monkeypatch):
    payload = {
        "format": "unsloth-history-archive-v1",
        "messages": [{"chat_id": "chat-a", "role": "user", "content": "Привіт"}],
    }
    monkeypatch.setattr(memory_archive, "export_json", lambda: payload)

    response = client.get("/api/settings/history-archive/export")

    assert response.status_code == 200
    assert response.headers["content-disposition"] == 'attachment; filename="history-archive.json"'
    assert response.headers["content-type"] == "application/json; charset=utf-8"
    assert response.json() == payload
