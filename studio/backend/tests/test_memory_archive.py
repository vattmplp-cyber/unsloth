# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

import pytest

_BACKEND_DIR = str(Path(__file__).resolve().parent.parent)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from core import chat_memory, memory_archive
from core.inference import compaction_transcript
from storage import studio_db


@pytest.fixture
def archive_db(tmp_path, monkeypatch):
    path = tmp_path / "studio.sqlite"
    settings = {
        "history_archive_settings": {
            **memory_archive.DEFAULTS,
            "archiveEnabled": True,
            "archiveOnCompact": True,
            "stripThinkBeforeIndex": True,
            "defaultChatMemoryMode": "all_chats",
            "defaultRecallScope": "current",
        },
        "learned_memory_enabled": True,
    }

    def connect():
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    monkeypatch.setattr(studio_db, "get_connection", connect)
    monkeypatch.setattr(
        studio_db, "get_app_setting", lambda key, default=None: settings.get(key, default)
    )
    monkeypatch.setattr(
        studio_db,
        "upsert_app_settings",
        lambda updates, read_back=False: settings.update(updates),
    )
    monkeypatch.setattr(
        studio_db,
        "get_chat_thread",
        lambda thread_id: {"id": thread_id, "projectId": None},
    )
    monkeypatch.setattr(studio_db, "get_chat_project", lambda project_id: None)
    return settings, connect


def _message(role, content, **extra):
    return {"role": role, "content": content, **extra}


def _search(conn, query, chat_id=None):
    sql = (
        "SELECT history_archive_meta.chat_id FROM history_archive_fts "
        "JOIN history_archive_meta ON history_archive_meta.id=history_archive_fts.rowid "
        "WHERE history_archive_fts MATCH ?"
    )
    args = [memory_archive.sanitize_match_query(query)]
    if chat_id:
        sql += " AND history_archive_fts.chat_id=?"
        args.append(chat_id)
    return [row[0] for row in conn.execute(sql, args).fetchall()]


def test_fts_indexes_cyrillic_english_and_sanitizes_flag_queries(archive_db):
    _, connect = archive_db
    assert memory_archive.archive_messages(
        "chat-a",
        [
            _message("user", "Налаштування пам'яті для CUDA experts"),
            _message("assistant", "The expert memory uses CUDA kernels."),
            _message("user", "Build with --ram-experts-mib 3072"),
        ],
    ) == 3
    conn = connect()
    try:
        assert _search(conn, "Налаштування пам'яті")
        assert _search(conn, "CUDA experts")
        assert _search(conn, "--ram-experts-mib 3072")
        assert memory_archive.sanitize_match_query("--ram-experts-mib 3072") == (
            '"ram" OR "experts" OR "mib" OR "3072"'
        )
    finally:
        conn.close()


def test_think_tags_are_stripped_only_when_configured(archive_db, monkeypatch):
    settings, _ = archive_db
    message = _message("assistant", "visible <think>secret reasoning</think> answer")
    assert memory_archive._message_text(message) == "visible   answer"
    settings["history_archive_settings"]["stripThinkBeforeIndex"] = False
    assert "secret reasoning" in memory_archive._message_text(message)


def test_insert_ignore_and_fallback_message_id_are_deterministic(archive_db):
    _, connect = archive_db
    message = _message("user", "same text", created_at=1_700_000_000)
    first = memory_archive.stable_message_id("chat-a", message, 0)
    assert first == memory_archive.stable_message_id("chat-a", message, 0)
    assert first.startswith("sha256:")
    assert memory_archive.archive_messages("chat-a", [message]) == 1
    assert memory_archive.archive_messages("chat-a", [message]) == 0
    conn = connect()
    try:
        assert conn.execute("SELECT COUNT(*) FROM history_archive_meta").fetchone()[0] == 1
    finally:
        conn.close()


def test_delete_and_reset_sync_fts_and_preserve_learned_memory(archive_db):
    _, connect = archive_db
    conn = connect()
    try:
        conn.execute(
            "CREATE TABLE learned_memory (scope TEXT PRIMARY KEY, revision INTEGER, entries TEXT)"
        )
        conn.execute(
            "INSERT INTO learned_memory VALUES ('personal', 7, '{\"keep\": true}')"
        )
        conn.commit()
    finally:
        conn.close()

    memory_archive.archive_messages("chat-a", [_message("user", "alpha archive entry")])
    memory_archive.archive_messages("chat-b", [_message("user", "beta archive entry")])
    assert memory_archive.delete_chat("chat-a") == 1
    conn = connect()
    try:
        assert _search(conn, "alpha") == []
        assert _search(conn, "beta") == ["chat-b"]
    finally:
        conn.close()

    assert memory_archive.reset() == 1
    conn = connect()
    try:
        assert _search(conn, "beta") == []
        row = conn.execute(
            "SELECT revision, entries FROM learned_memory WHERE scope='personal'"
        ).fetchone()
        assert row["revision"] == 7
        assert row["entries"] == '{"keep": true}'
        assert conn.execute("SELECT COUNT(*) FROM history_archive_meta").fetchone()[0] == 0
    finally:
        conn.close()


def test_archive_on_compact_setting_disables_fts_writes(archive_db):
    settings, connect = archive_db
    settings["history_archive_settings"]["archiveOnCompact"] = False
    assert memory_archive.archive_messages(
        "chat-a", [_message("user", "must not be indexed")]
    ) == 0
    conn = connect()
    try:
        assert conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' "
            "AND name='history_archive_meta'"
        ).fetchone()[0] == 0
    finally:
        conn.close()


def test_off_blocks_recall_learned_memory_and_compaction_archive(archive_db):
    settings, _ = archive_db
    settings["memory_mode:chat-a"] = "off"
    assert memory_archive.chat_mode("chat-a") == "off"
    assert memory_archive.archive_messages("chat-a", [_message("user", "private phrase")]) == 0
    assert chat_memory.recall_offer("chat-a") == []
    assert "disabled" in chat_memory.recall_execute({"query": "private"}, "chat-a")
    status, context = chat_memory._memory_status("chat-a")
    assert status == "thread_disabled" and context is None
    injected = chat_memory.context(
        "chat-a", thread={"id": "chat-a", "projectId": None}
    )
    assert injected["status"] == "thread_disabled"
    assert injected["text"] == ""


def test_this_chat_clamps_scope_and_all_chats_can_search_cross_chat(archive_db):
    settings, _ = archive_db
    memory_archive.archive_messages("chat-a", [_message("user", "shared phrase from A")])
    memory_archive.archive_messages("chat-b", [_message("user", "shared phrase from B")])

    settings["memory_mode:chat-a"] = "this_chat"
    current = memory_archive.search("shared phrase", chat_id="chat-a", scope="all")
    assert [row["chat_id"] for row in current] == ["chat-a"]
    properties = chat_memory.recall_offer("chat-a")[0]["function"]["parameters"]["properties"]
    assert "scope" not in properties

    settings["memory_mode:chat-a"] = "all_chats"
    assert {row["chat_id"] for row in memory_archive.search(
        "shared phrase", chat_id="chat-a", scope="all"
    )} == {"chat-a", "chat-b"}
    assert "scope" in chat_memory.recall_offer("chat-a")[0]["function"]["parameters"]["properties"]


def test_compaction_archive_counts_evictions_and_preserves_transcript(archive_db):
    _, _ = archive_db
    before = [
        _message("user", "old compacted turn", id="old"),
        _message("assistant", "old answer", id="answer"),
        _message("user", "latest turn", id="latest"),
    ]
    after = [before[-1]]
    assert memory_archive.archive_evicted_messages("chat-a", before, after) == 2
    system = {"role": "system", "content": "<carried_forward>\n\nSummary"}
    linked = compaction_transcript.link_in_block([system], "/sandbox/transcript-chat-a.md")
    assert "transcript-chat-a.md" in linked[0]["content"]
    assert compaction_transcript.link_in_block(
        linked, "/sandbox/transcript-chat-a.md"
    ) is linked
    assert compaction_transcript.file_name("chat/a") == "transcript-chat_a.md"



def test_history_search_handles_ukrainian_apostrophes_and_inflections(archive_db):
    memory_archive.archive_messages(
        "chat-a",
        [
            _message("user", "Пам'ять зберігає налаштування проєкту та його рішення."),
            _message("user", "Окремий запис згадує тільки проєкт без потрібних деталей."),
        ],
    )
    found = memory_archive.search(
        "пам’яті налаштуванні проєктів", chat_id="chat-a", scope="current"
    )
    assert len(found) == 1
    assert "Пам" in found[0]["snippet"]


def test_natural_language_history_search_requires_all_subject_terms_first(archive_db):
    memory_archive.archive_messages(
        "chat-a",
        [
            _message("user", "Ми зберегли пам'ять про налаштування драйвера CUDA."),
            _message("user", "CUDA присутня в іншому повідомленні, але без цих деталей."),
        ],
    )
    found = memory_archive.search(
        "що було про пам’яті та налаштування драйверів CUDA",
        chat_id="chat-a",
        scope="current",
    )
    assert len(found) == 1
    assert "драйвера" in found[0]["snippet"]


def test_history_query_builder_is_phrase_then_all_terms_then_broad_fallback():
    from core.memory_search import history_queries

    strict, broad = history_queries("пам'яті та налаштування")
    assert strict[0] == '"пам яті та налаштування"'
    assert " AND " in strict[-1]
    assert " OR " in broad
    assert '"ят"*' in strict[-1]



def test_ukrainian_memory_search_keeps_short_apostrophe_stems():
    from core.memory_search import term_forms

    assert term_forms("яті") == frozenset({"яті", "ят"})
    assert term_forms("ять") == frozenset({"ять", "ят"})
