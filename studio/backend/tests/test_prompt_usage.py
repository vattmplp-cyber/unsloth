# SPDX-License-Identifier: AGPL-3.0-only

from types import SimpleNamespace

from core.inference.prompt_usage import PromptUsage


def test_multimodal_provider_usage_calibrates_real_prompt_tokens():
    tools = []
    client = SimpleNamespace(base_url="https://playstrata.example/v1")
    usage = PromptUsage(120_000)
    usage.prepare(client, "Qwen4-35B-A3B", tools, "auto")
    messages = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "Inspect this screenshot."},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
            ],
        }
    ]
    usage.record(
        messages,
        {"prompt_tokens": 21_600, "completion_tokens": 12, "total_tokens": 21_612},
        estimated_prompt_tokens=105_000,
    )
    # One screenshot cannot drive the suffix calibration below the 0.25 safety floor.
    assert usage.scale == 0.25
    # The conservative fallback would be much larger; the exact multimodal prefix wins.
    assert usage.estimate(messages, tools, lambda _messages: 105_000) == 21_600


def test_multimodal_calibration_prices_only_the_appended_tool_turn_suffix():
    tools = []
    client = SimpleNamespace(base_url="https://playstrata.example/v1")
    usage = PromptUsage(120_000)
    usage.prepare(client, "Qwen4-35B-A3B", tools, "auto")
    prefix = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "Inspect this screenshot."},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
            ],
        }
    ]
    usage.record(
        prefix,
        {"prompt_tokens": 21_600, "completion_tokens": 12, "total_tokens": 21_612},
        estimated_prompt_tokens=105_000,
    )
    appended = prefix + [{"role": "tool", "content": "HTML result " * 100}]

    def conservative(messages):
        return 105_000 if len(messages) == 1 else 105_080

    assert usage.estimate(appended, tools, conservative) == 21_628
    # A turn without provider usage retains the last valid provider calibration.
    usage.record(appended, None)
    assert usage.estimate(appended, tools, conservative) == 21_628
