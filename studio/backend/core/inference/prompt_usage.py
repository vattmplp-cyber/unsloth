# SPDX-License-Identifier: AGPL-3.0-only

import copy


class PromptUsage:
    def __init__(self, window):
        self.window = window
        self.prefix = None
        self.scope = None
        self.scale = 1.0

    def prepare(self, client, model, tools, choice):
        if tools and len(tools) > 256:
            self.prefix = self.scope = None
            return
        identity = getattr(client, "prompt_template_identity", None)
        peer = (client, getattr(client, "base_url", None))
        scope = (peer, model, identity(model) if identity else None, tools, choice)
        if self.scope != scope:
            self.prefix = None
            self.scale = 1.0
            self.scope = (*scope[:3], copy.deepcopy(tools), copy.deepcopy(choice))

    def record(self, messages, usage, *, estimated_prompt_tokens=None):
        count = (usage or {}).get("prompt_tokens")
        if usage and (
            usage.get("compaction_input_tokens")
            or usage.get("compaction_output_tokens")
            or ("context_tokens" in usage and usage["context_tokens"] != usage.get("total_tokens"))
        ):
            return
        if (
            type(count) is int
            and 0 < count <= self.window
            and self.scope is not None
            and messages
            and len(messages) <= 2048
        ):
            # The provider count includes actual image/audio pricing; preserve exact nested parts.
            # A bounded ratio calibrates only later additions, so a single screenshot cannot
            # collapse future estimates or permanently disable calibration.
            if type(estimated_prompt_tokens) is int and estimated_prompt_tokens > 0:
                self.scale = max(0.25, min(2.0, count / estimated_prompt_tokens))
            self.prefix = copy.deepcopy(messages)
            self.tokens = count

    def estimate(self, messages, tools, fallback):
        if (
            self.prefix
            and self.scope is not None
            and tools == self.scope[3]
            and messages[: len(self.prefix)] == self.prefix
        ):
            suffix = messages[len(self.prefix) :]
            if not suffix:
                # A real count below the conservative estimate is still authoritative.
                return self.tokens
            # Count only what was appended using the same fitted counter. This carries new media
            # allowances and tool costs forward without re-estimating the calibrated prefix.
            extra = max(0, fallback(messages) - fallback(self.prefix))
            calibrated_extra = round(extra * self.scale)
            # Bound both the calibration factor and the actual appended delta. Provider usage
            # remains authoritative for the saved prefix; this only prices new tool/media content.
            calibrated_extra = max(0, min(calibrated_extra, self.window))
            return self.tokens + calibrated_extra + (
                max(8, (calibrated_extra + 7) // 8) if calibrated_extra else 0
            )
        return fallback(messages)
