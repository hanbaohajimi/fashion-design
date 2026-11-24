import base64
import json
import wave

import pytest
import requests

from fashion_runway.config import Settings
from fashion_runway.providers import ProviderError, Providers


@pytest.fixture
def adapter(monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    monkeypatch.setenv("RUNWAY_MUSIC_PROVIDER", "seed_audio")
    monkeypatch.setenv("RUNWAY_MUSIC_SEED_AUDIO_API_KEY", "test-speech-key")
    monkeypatch.setenv("RUNWAY_MUSIC_ENABLED", "true")
    return Providers(Settings.from_env())


def reply(status, result):
    response = requests.Response()
    response.status_code = status
    response.headers["X-Tt-Logid"] = "fixture-log-id"
    response._content = json.dumps(result).encode()
    return response


def test_seed_audio_uses_seed_model_and_its_own_key(adapter, monkeypatch, tmp_path):
    fixture = tmp_path / "provider.wav"
    with wave.open(str(fixture), "wb") as audio:
        audio.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
        audio.writeframes(b"\0\0" * 44100)

    def synthesize(url, *, headers, json, timeout, allow_redirects):
        assert url == "https://openspeech.bytedance.com/api/v3/tts/create"
        assert headers["X-Api-Key"] == "test-speech-key"
        assert headers["X-Api-Request-Id"]
        assert timeout == adapter.settings.music_timeout
        assert not allow_redirects
        assert json["model"] == "seed-audio-1.0"
        assert json["audio_config"] == {"format": "wav", "sample_rate": 44100}
        assert "约 5 秒" in json["text_prompt"]
        assert "无任何人声" in json["text_prompt"]
        assert "竹叶秀场" in json["text_prompt"]
        return reply(200, {
            "audio": base64.b64encode(fixture.read_bytes()).decode(),
            "duration": 1.0,
            "original_duration": 1.2,
            "url": "https://example.invalid/private-url",
        })

    monkeypatch.setattr(requests, "post", synthesize)
    monkeypatch.setattr(requests, "get", lambda *args, **kwargs: pytest.fail("Unexpected audio download"))
    output = tmp_path / "music.mp3"
    assert adapter.music("竹叶秀场", output, 5.042) == {
        "providerLogId": "fixture-log-id", "originalDurationSeconds": 1.2,
    }
    assert adapter.tools.probe(output)["duration_ms"] >= 1000
    assert adapter.settings.capabilities()["music"]
    assert "test-speech-key" not in str(adapter.settings.model_snapshot())


@pytest.mark.parametrize(("status", "result", "error_code", "uncertain"), [
    (403, {"code": 30000003, "message": "sensitive response"}, "SEED_AUDIO_HTTP_403", False),
    (200, {"code": 20000000, "audio": "invalid%!?"}, "SEED_AUDIO_INVALID_RESULT", True),
    (200, {"url": "https://example.invalid/private-url"}, "SEED_AUDIO_INVALID_RESULT", True),
])
def test_seed_audio_errors_do_not_expose_payload(adapter, monkeypatch, tmp_path, status, result, error_code, uncertain):
    monkeypatch.setattr(requests, "post", lambda *args, **kwargs: reply(status, result))
    output = tmp_path / "music.mp3"
    with pytest.raises(ProviderError, match=error_code) as error:
        adapter.music("配乐", output, 5)
    assert error.value.uncertain == uncertain
    assert error.value.details["requestId"] == "fixture-log-id"
    assert "sensitive" not in str(error.value.details)
    assert "private-url" not in str(error.value.details)
    assert not output.exists()


def test_seed_audio_does_not_use_ark_key(adapter, monkeypatch, tmp_path):
    monkeypatch.setenv("ARK_API_KEY", "fixture-ark-key")
    monkeypatch.delenv("RUNWAY_MUSIC_SEED_AUDIO_API_KEY")
    settings = Settings.from_env()
    assert settings.capabilities()["video"]
    assert not settings.capabilities()["music"]
    monkeypatch.setattr(requests, "post", lambda *args, **kwargs: pytest.fail("Unexpected provider call"))
    with pytest.raises(ProviderError, match="PROVIDER_NOT_CONFIGURED:seed_audio"):
        Providers(settings).music("配乐", tmp_path / "music.mp3", 5)
