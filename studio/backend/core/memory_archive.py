# SPDX-License-Identifier: AGPL-3.0-only
"""Local, account-scoped FTS5 archive of messages evicted by context compaction."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Any

from storage import studio_db
from core.memory_search import history_queries

DEFAULTS = {
    "archiveEnabled": True,
    "archiveOnCompact": True,
    "stripThinkBeforeIndex": True,
    "defaultChatMemoryMode": "all_chats",
    "defaultRecallScope": "current",
    "maxRecallResults": 5,
    "recallSnippetLength": 400,
}
_ALLOWED_MODES = {"off", "this_chat", "all_chats"}
_ALLOWED_SCOPES = {"current", "all"}
_THINK = re.compile(r"<think\b[^>]*>.*?</think\s*>", re.I | re.S)
_WORD = re.compile(r"[^\W_]+", re.UNICODE)


def settings() -> dict[str, Any]:
    stored = studio_db.get_app_setting("history_archive_settings", {})
    value = {**DEFAULTS, **(stored if isinstance(stored, dict) else {})}
    value["archiveEnabled"] = value["archiveEnabled"] is True
    value["archiveOnCompact"] = value["archiveOnCompact"] is True
    value["stripThinkBeforeIndex"] = value["stripThinkBeforeIndex"] is True
    if value["defaultChatMemoryMode"] not in _ALLOWED_MODES:
        value["defaultChatMemoryMode"] = DEFAULTS["defaultChatMemoryMode"]
    if value["defaultRecallScope"] not in _ALLOWED_SCOPES:
        value["defaultRecallScope"] = DEFAULTS["defaultRecallScope"]
    value["maxRecallResults"] = _clamp(value["maxRecallResults"], 1, 10, 5)
    value["recallSnippetLength"] = _clamp(value["recallSnippetLength"], 150, 1200, 400)
    return value


def save_settings(patch: dict[str, Any]) -> dict[str, Any]:
    current = settings()
    allowed = set(DEFAULTS)
    if set(patch) - allowed:
        raise ValueError("Unknown archive setting.")
    current.update(patch)
    # Reuse the shared application settings store; no second database or config file.
    current = _validated(current)
    studio_db.upsert_app_settings({"history_archive_settings": current}, read_back=False)
    return current


def _validated(value: dict[str, Any]) -> dict[str, Any]:
    out = {**DEFAULTS, **value}
    for key in ("archiveEnabled", "archiveOnCompact", "stripThinkBeforeIndex"):
        if not isinstance(out[key], bool):
            raise ValueError(f"{key} must be boolean.")
    if out["defaultChatMemoryMode"] not in _ALLOWED_MODES:
        raise ValueError("Invalid default chat memory mode.")
    if out["defaultRecallScope"] not in _ALLOWED_SCOPES:
        raise ValueError("Invalid default recall scope.")
    out["maxRecallResults"] = _clamp(out["maxRecallResults"], 1, 10, 5)
    out["recallSnippetLength"] = _clamp(out["recallSnippetLength"], 150, 1200, 400)
    return out


def _clamp(value: Any, low: int, high: int, fallback: int) -> int:
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError, OverflowError):
        return fallback


def _connection() -> sqlite3.Connection:
    conn = studio_db.get_connection()
    conn.execute("""CREATE TABLE IF NOT EXISTS history_archive_meta (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        msg_id TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        content TEXT NOT NULL
    )""")
    conn.execute("""CREATE VIRTUAL TABLE IF NOT EXISTS history_archive_fts USING fts5(
        content,
        chat_id UNINDEXED,
        role UNINDEXED,
        content='history_archive_meta',
        content_rowid='id',
        tokenize='unicode61'
    )""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS history_archive_ai
        AFTER INSERT ON history_archive_meta BEGIN
        INSERT INTO history_archive_fts(rowid, content, chat_id, role)
        VALUES (new.id, new.content, new.chat_id, new.role);
    END""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS history_archive_ad
        AFTER DELETE ON history_archive_meta BEGIN
        INSERT INTO history_archive_fts(history_archive_fts, rowid, content, chat_id, role)
        VALUES ('delete', old.id, old.content, old.chat_id, old.role);
    END""")
    return conn


def strip_think(text: str) -> str:
    return _THINK.sub(" ", text)


def _message_text(message: dict[str, Any]) -> str:
    content = message.get("content")
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = "\n".join(
            str(part.get("text") or "") for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    else:
        text = ""
    if settings()["stripThinkBeforeIndex"]:
        text = strip_think(text)
    return text.strip()


def stable_message_id(chat_id: str, message: dict[str, Any], ordinal: int = 0) -> str:
    explicit = message.get("id") or message.get("message_id") or message.get("msg_id")
    if isinstance(explicit, (str, int)) and str(explicit):
        return str(explicit)
    material = json.dumps(
        [chat_id, message.get("role"), message.get("created_at") or message.get("timestamp"),
         _message_text(message), ordinal],
        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    )
    return "sha256:" + hashlib.sha256(material.encode("utf-8")).hexdigest()


def chat_mode(chat_id: str | None) -> str:
    if not chat_id:
        return "off"
    # Legacy per-chat opt-out remains authoritative.
    if studio_db.get_app_setting("memory_disabled:" + chat_id, False):
        return "off"
    mode = studio_db.get_app_setting("memory_mode:" + chat_id, None)
    if mode in _ALLOWED_MODES:
        return mode
    return settings()["defaultChatMemoryMode"]


def archive_messages(chat_id: str, messages: list[dict[str, Any]]) -> int:
    config = settings()
    if not chat_id or not config["archiveEnabled"] or not config["archiveOnCompact"]:
        return 0
    if chat_mode(chat_id) == "off":
        return 0
    conn = _connection()
    inserted = 0
    try:
        conn.execute("BEGIN IMMEDIATE")
        for index, message in enumerate(messages):
            if not isinstance(message, dict):
                continue
            role = str(message.get("role") or "")
            if role not in {"user", "assistant", "tool"}:
                continue
            content = _message_text(message)
            if not content:
                continue
            created = message.get("created_at") or message.get("timestamp")
            try:
                created_at = int(created)
                if created_at > 10**12:
                    created_at //= 1000
            except (TypeError, ValueError, OverflowError):
                created_at = int(time.time())
            msg_id = stable_message_id(chat_id, message, index)
            cur = conn.execute(
                """INSERT OR IGNORE INTO history_archive_meta
                   (chat_id, msg_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)""",
                (chat_id, msg_id, role, created_at, content),
            )
            inserted += max(0, cur.rowcount)
        conn.commit()
        return inserted
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def archive_evicted_messages(
    chat_id: str, before: list[dict[str, Any]], after: list[dict[str, Any]]
) -> int:
    """Index exactly the messages removed by a compaction fit."""
    from core.inference.context_window import evicted_messages

    return archive_messages(chat_id, evicted_messages(before, after))


def sanitize_match_query(query: str) -> str:
    """Convert arbitrary model/user text into a safe unicode61 OR query."""
    if not isinstance(query, str):
        return ""
    terms = _WORD.findall(query)[:32]
    return " OR ".join('"' + term.replace('"', '""') + '"' for term in terms)


def search(query: str, *, chat_id: str | None = None, scope: str = "current",
           limit: int | None = None) -> list[dict[str, Any]]:
    if scope not in _ALLOWED_SCOPES:
        scope = "current"
    if chat_id and chat_mode(chat_id) == "off":
        return []
    if chat_id and chat_mode(chat_id) == "this_chat":
        scope = "current"
    strict_matches, broad_match = history_queries(query)
    if not strict_matches:
        return []
    config = settings()
    limit = _clamp(limit if limit is not None else config["maxRecallResults"], 1,
                   config["maxRecallResults"], config["maxRecallResults"])
    snippet_len = config["recallSnippetLength"]
    conn = _connection()
    try:
        where = "history_archive_fts MATCH ?"
        scope_args: list[Any] = []
        if scope == "current":
            if not chat_id:
                return []
            where += " AND history_archive_fts.chat_id = ?"
            scope_args.append(chat_id)

        results: list[dict[str, Any]] = []
        seen: set[str] = set()
        total = 0

        def collect(match: str) -> None:
            nonlocal total
            rows = conn.execute(
                f"""SELECT history_archive_meta.chat_id, history_archive_meta.msg_id,
                           history_archive_meta.role, history_archive_meta.created_at,
                           snippet(history_archive_fts, 0, '', '', ' … ', 16) AS excerpt,
                           bm25(history_archive_fts) AS rank
                    FROM history_archive_fts
                    JOIN history_archive_meta ON history_archive_meta.id=history_archive_fts.rowid
                    WHERE {where}
                    ORDER BY rank, history_archive_meta.created_at DESC
                    LIMIT ?""",
                (match, *scope_args, limit),
            ).fetchall()
            for row in rows:
                message_id = str(row["msg_id"])
                if message_id in seen or len(results) >= limit:
                    continue
                excerpt = str(row["excerpt"] or "")[:snippet_len]
                remaining = max(0, 12000 - total)
                if not remaining:
                    return
                excerpt = excerpt[:remaining]
                total += len(excerpt)
                seen.add(message_id)
                results.append({
                    "chat_id": row["chat_id"], "role": row["role"],
                    "created_at": row["created_at"], "snippet": excerpt,
                })

        # Phrase exact first; then every significant term. Inflection prefixes are
        # alternatives, not stemming written into the stored archive.
        for match in strict_matches:
            collect(match)
            if len(results) >= limit:
                break
        # Only broaden to OR if the phrase and all-term searches found nothing.
        if not results and broad_match and broad_match not in strict_matches:
            collect(broad_match)
        return results
    finally:
        conn.close()


def stats() -> dict[str, Any]:
    conn = _connection()
    try:
        messages, chats = conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT chat_id) FROM history_archive_meta"
        ).fetchone()
        db_path = getattr(studio_db, "DB_PATH", None) or getattr(studio_db, "DATABASE_PATH", None)
        if db_path is None:
            db_path = getattr(studio_db, "DB_FILE", "")
        path = str(db_path or "")
        try:
            size = os.path.getsize(path) if path else 0
        except OSError:
            size = 0
        return {"dbPath": path, "sizeBytes": size,
                "archivedMessageCount": messages, "archivedChatCount": chats}
    finally:
        conn.close()


def delete_chat(chat_id: str) -> int:
    conn = _connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cur = conn.execute("DELETE FROM history_archive_meta WHERE chat_id=?", (chat_id,))
        conn.commit()
        return cur.rowcount
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def reset() -> int:
    conn = _connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cur = conn.execute("DELETE FROM history_archive_meta")
        conn.execute("INSERT INTO history_archive_fts(history_archive_fts) VALUES ('rebuild')")
        conn.commit()
        return cur.rowcount
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def export_json() -> dict[str, Any]:
    conn = _connection()
    try:
        rows = conn.execute(
            "SELECT chat_id, msg_id, role, created_at, content FROM history_archive_meta ORDER BY created_at"
        ).fetchall()
        return {"format": "unsloth-history-archive-v1",
                "messages": [dict(row) for row in rows]}
    finally:
        conn.close()


def pin_to_memory(content: str, thread_id: str | None = None) -> dict[str, Any]:
    """Append a pinned message to personal learned_memory with optimistic revision handling."""
    from core import chat_memory
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Message content is empty.")
    block = chat_memory.read()
    entries = block["entries"]
    key = "pinned_" + hashlib.sha256(content.encode("utf-8")).hexdigest()[:16]
    value = content.strip()[:1800]
    revision = chat_memory.update(None, key, value, block["revision"], thread_id)
    return {"revision": revision, "key": key}
