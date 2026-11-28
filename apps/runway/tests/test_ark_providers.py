import base64
import json

import pytest
from PIL import Image

from fashion_runway.config import AMUX_TEXT_MODEL, ARK_BASE_URL, SEEDANCE_MODEL, SEEDREAM_MODEL, Settings
from fashion_runway.providers import ProviderError, Providers
from fashion_runway.worker import captured_settings


@pytest.fixture
def adapter(monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    monkeypatch.setenv("ARK_API_KEY", "ark-test")
    monkeypatch.setenv("AMUX_BASE_URL", "https://gateway.amux.ai/v1")
    monkeypatch.setenv("AMUX_API_KEY", "amux-test")
    monkeypatch.setenv("AMUX_CLAUDE_MODEL", AMUX_TEXT_MODEL)
    return Providers(Settings.from_env())


def test_opus_reads_native_structured_text_after_thinking(adapter, monkeypatch):
    def call(operation, url, headers, payload):
        assert operation == "LLM"
        assert url == "https://gateway.amux.ai/v1/messages"
        assert headers["x-api-key"] == "amux-test"
        assert payload["model"] == AMUX_TEXT_MODEL
        assert payload["output_config"]["format"]["schema"]["required"] == ["improved_input"]
        assert "tool_choice" not in payload
        return {"content": [{"type": "thinking"}, {
            "type": "text", "text": json.dumps({"improved_input": "A linen runway show."}),
        }], "stop_reason": "end_turn"}

    monkeypatch.setattr(adapter, "request_json", call)
    assert adapter.improve("亚麻服装秀") == "A linen runway show."


def test_seedream_edits_and_seedance_submits_a_silent_five_second_shot(adapter, monkeypatch, tmp_path):
    original = tmp_path / "original.png"
    Image.new("RGB", (1024, 1024), "white").save(original)
    frame = tmp_path / "frame.png"
    expected = base64.b64encode(original.read_bytes()).decode("ascii")

    def call(operation, url, headers, payload):
        assert headers["Authorization"] == "Bearer ark-test"
        if operation == "IMAGE":
            assert url == ARK_BASE_URL + "/images/generations"
            assert payload["model"] == SEEDREAM_MODEL
            assert payload["image"] == ["data:image/png;base64," + expected]
            return {"data": [{"b64_json": expected}]}
        assert url == ARK_BASE_URL + "/contents/generations/tasks"
        assert payload["model"] == SEEDANCE_MODEL == "doubao-seedance-2-5-260628"
        assert payload["resolution"] == "1080p"
        assert payload["content"][1]["role"] == "first_frame"
        assert payload["content"][1]["image_url"]["url"] == "data:image/png;base64," + expected
        assert payload["duration"] == 5
        assert payload["ratio"] == "adaptive"
        assert payload["generate_audio"] is False
        return {"id": "cgt-test-generation"}

    monkeypatch.setattr(adapter, "request_json", call)
    adapter.image("A runway first frame", [original], frame, "storyboard")
    assert frame.read_bytes() == original.read_bytes()
    assert adapter.submit_video(frame) == "cgt-test-generation"


def test_seedance_reuses_the_captured_flash_model_at_720p(adapter, monkeypatch, tmp_path):
    flash_model = "doubao-seedance-2-5-flash-261115"
    historical = Providers(captured_settings(adapter.settings, {"mode": "live", "videoModel": flash_model}))
    frame = tmp_path / "frame.png"
    Image.new("RGB", (32, 32), "white").save(frame)

    def call(operation, _url, _headers, payload):
        assert operation == "VIDEO_SUBMIT"
        assert payload["model"] == flash_model
        assert payload["resolution"] == "720p"
        return {"id": "cgt-historical-generation"}

    monkeypatch.setattr(historical, "request_json", call)
    assert historical.submit_video(frame) == "cgt-historical-generation"


def test_seedance_discards_a_malformed_submission_receipt(adapter, monkeypatch, tmp_path):
    frame = tmp_path / "frame.png"
    Image.new("RGB", (1024, 1024), "white").save(frame)
    monkeypatch.setattr(adapter, "request_json", lambda *_: {"id": "../not-a-task"})
    with pytest.raises(ProviderError, match="VIDEO_SUBMISSION_ID_MISSING") as error:
        adapter.submit_video(frame)
    assert error.value.uncertain


@pytest.mark.parametrize("body", [b'{"id":', b"[]"])
def test_successful_http_submit_without_a_readable_receipt_is_uncertain(adapter, monkeypatch, tmp_path, body):
    import requests

    response = requests.Response()
    response.status_code = 200
    response._content = body
    monkeypatch.setattr(requests, "request", lambda *args, **kwargs: response)
    frame = tmp_path / "frame.png"
    Image.new("RGB", (32, 32), "white").save(frame)
    with pytest.raises(ProviderError, match="VIDEO_SUBMISSION_ID_MISSING") as error:
        adapter.submit_video(frame)
    assert error.value.uncertain
