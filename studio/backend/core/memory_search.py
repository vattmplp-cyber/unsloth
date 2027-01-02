# SPDX-License-Identifier: AGPL-3.0-only
"""Shared, dependency-free token handling for local memory recall.

The goal is predictable multilingual lexical retrieval, not pretending that
suffix rules are a full Ukrainian lemmatizer or a semantic embedding model.
"""

from __future__ import annotations

import re
from typing import Any

_WORD = re.compile(r"[^\W_]+", re.UNICODE)
_UKRAINIAN = re.compile(r"^[а-яіїєґ]+$", re.IGNORECASE)

# Longest first so e.g. "налаштуваннями" is reduced before its shorter ending.
_UKRAINIAN_SUFFIXES = tuple(sorted({
    "уваннями", "юваннями", "еннями", "іннями", "аннями",
    "уваннях", "юваннях", "еннях", "іннях", "аннях",
    "уванням", "юванням", "енням", "інням", "анням",
    "ування", "ювання", "ення", "іння", "ання",
    "ннями", "ннях", "нням", "нню", "ння",
    "ями", "ами", "ого", "ому", "ими", "ої", "ій",
    "ові", "еві", "єві", "ях", "ах", "ів", "їв", "ей",
    "ям", "ам", "ем", "єм", "ом", "ою", "ею", "єю",
    "у", "ю", "а", "я", "і", "ї", "и", "е", "о", "ь",
}, key=len, reverse=True))

STOPWORDS = frozenset("""
a an and are as at be been but by can could did do does for from had has have how
i in into is it its me my of on or our please should so that the their them there
these they this those to us was we were what when where which who why will with
would you your
а або але без був була були було бути буде будуть є в вам вас ваш ваша ваше ваші
ви він вона вони воно все всі вся де коли чому що скільки який яка яке які до для
його її їх з за зі із й і та той така таке такі те це цей ця цього цій цим цими чи
щоб я ми мені мене мій моя моє мої наш наша наше наші над під тут там тоді вже ще
саме у на по про при від як яка яке які
""".split())


def tokens(text: str, *, drop_stopwords: bool = False, limit: int = 32) -> list[str]:
    """Case-folded Unicode words; apostrophe styles naturally become boundaries."""
    if not isinstance(text, str):
        return []
    values = [word.casefold() for word in _WORD.findall(text)[:limit]]
    if drop_stopwords:
        filtered = [word for word in values if word not in STOPWORDS]
        return filtered or values
    return values


def term_forms(word: str) -> frozenset[str]:
    """Exact token plus one conservative Ukrainian inflection stem."""
    word = (word or "").casefold()
    forms = {word}
    if _UKRAINIAN.fullmatch(word):
        for suffix in _UKRAINIAN_SUFFIXES:
            if word.endswith(suffix):
                stem = word[:-len(suffix)]
                if len(stem) >= 2:
                    forms.add(stem)
                break
    return frozenset(forms)


def _quoted(word: str) -> str:
    return '"' + word.replace('"', '""') + '"'


def fts_term_expression(word: str) -> str:
    """Safe FTS5 exact/prefix alternative for one query term."""
    alternatives = [_quoted(word)]
    if _UKRAINIAN.fullmatch(word):
        forms = term_forms(word)
        stem = next((form for form in forms if form != word), None)
        if stem:
            alternatives.append(_quoted(stem) + "*")
    return "(" + " OR ".join(dict.fromkeys(alternatives)) + ")"


def history_queries(query: str) -> tuple[list[str], str]:
    """Phrase first, then AND of significant terms, with OR as last-resort fallback."""
    words = tokens(query)
    if not words:
        return [], ""
    significant = tokens(query, drop_stopwords=True)
    strict: list[str] = []
    if len(words) > 1:
        strict.append(_quoted(" ".join(words)))
    required = " AND ".join(fts_term_expression(word) for word in dict.fromkeys(significant))
    if required not in strict:
        strict.append(required)
    broad = " OR ".join(fts_term_expression(word) for word in dict.fromkeys(significant))
    return strict, broad


def _matches(query_word: str, candidate_words: set[str]) -> bool:
    query_forms = term_forms(query_word)
    for candidate in candidate_words:
        candidate_forms = term_forms(candidate)
        if query_forms.intersection(candidate_forms):
            return True
        # Handles uncomplicated English inflections such as prefer/preferred.
        if any(
            len(left) >= 4 and (left.startswith(right) or right.startswith(left))
            for left in query_forms for right in candidate_forms
        ):
            return True
    return False


def rank_memory_entries(
    query: str, entries: dict[str, Any], *, limit: int = 8
) -> list[tuple[str, str, float]]:
    """Rank local facts by query-term coverage; never reads outside the supplied scope."""
    query_words = list(dict.fromkeys(tokens(query, drop_stopwords=True)))
    if not query_words or not isinstance(entries, dict):
        return []
    ranked: list[tuple[str, str, float]] = []
    for key, entry in entries.items():
        if not isinstance(key, str) or not isinstance(entry, dict):
            continue
        value = entry.get("value")
        if not isinstance(value, str):
            continue
        candidate_words = set(tokens(key.replace("_", " ") + " " + value))
        matched = sum(_matches(word, candidate_words) for word in query_words)
        if not matched:
            continue
        coverage = matched / len(query_words)
        key_words = set(tokens(key.replace("_", " ")))
        key_hits = sum(_matches(word, key_words) for word in query_words)
        exact = 1.0 if query.casefold().strip() in (key.casefold(), value.casefold()) else 0.0
        score = coverage + min(0.15, key_hits * 0.05) + exact
        ranked.append((key, value, score))
    ranked.sort(
        key=lambda item: (item[2], entries[item[0]].get("updated_at", 0), item[0]),
        reverse=True,
    )
    return ranked[: max(1, min(8, int(limit)))]
