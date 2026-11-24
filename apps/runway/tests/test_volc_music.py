import hashlib
import json
import subprocess
import wave
from urllib.parse import parse_qs, urlsplit

import pytest
import requests

from fashion_runway.config import Settings
from fashion_runway.providers import ProviderError, Providers


@pytest.fixture
def music_provider(monkeypatch):
    monkeypatch.setenv("RUNWAY_MUSIC_PROVIDER", "volcengine")
    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_AK", "fixture-ak")
    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_SK", "fixture-sk")
    monkeypatch.setenv("RUNWAY_POLL_INTERVAL_SECONDS", "0")
    return Providers(Settings.from_env())


def response(status, body):
    result = requests.Response()
    result.status_code = status
    result._content = json.dumps(body).encode("utf-8")
    return result


@pytest.mark.parametrize(
    ("billing", "seconds", "action", "duration"),
    [("postpaid", 5.042, "GenBGMForTime", 30), ("prepaid", 156, "GenBGM", 120)],
)
def test_submit_signs_utf8_payload_and_sets_duration(monkeypatch, billing, seconds, action, duration):
    monkeypatch.setenv("RUNWAY_MUSIC_PROVIDER", "volcengine")
    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_AK", "fixture-ak")
    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_SK", "fixture-sk")
    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_BILLING", billing)
    adapter = Providers(Settings.from_env())

    def submit(url, *, headers, data, timeout, allow_redirects):
        parsed = urlsplit(url)
        assert (parsed.scheme, parsed.hostname, parsed.path) == ("https", "open.volcengineapi.com", "/")
        assert parse_qs(parsed.query) == {"Action": [action], "Version": ["2024-08-12"]}
        assert not allow_redirects
        assert headers["X-Content-Sha256"] == hashlib.sha256(data).hexdigest()
        assert "/cn-beijing/imagination/request" in headers["Authorization"]
        assert "fixture-sk" not in headers["Authorization"]
        assert "竹影秀场".encode() in data
        body = json.loads(data)
        assert body["Version"] == "v5.0"
        assert body["Duration"] == duration
        assert body["Segments"] == [{"Name": "inst", "Duration": duration}]
        return response(200, {"Code": 0, "Result": {"TaskID": "202408308513817850019840"}})

    monkeypatch.setattr(requests, "post", submit)
    assert adapter.submit_music("竹影秀场，配乐 200 秒", seconds) == "202408308513817850019840"


def test_credential_error_exposes_status_and_provider_code_only(music_provider, monkeypatch):
    monkeypatch.setattr(requests, "post", lambda *args, **kwargs: response(403, {
        "ResponseMetadata": {"RequestId": "request-fixture", "Error": {
            "Code": "AccessDenied", "Message": "sensitive response data",
        }},
    }))
    with pytest.raises(ProviderError, match="VOLC_MUSIC_HTTP_403") as failure:
        music_provider.submit_music("走秀配乐", 5)
    assert not failure.value.uncertain
    assert failure.value.details == {"httpStatus": 403, "providerCode": "AccessDenied", "requestId": "request-fixture"}


def test_poll_retries_queries_downloads_and_encodes_wav(music_provider, monkeypatch, tmp_path):
    fixture = tmp_path / "provider.wav"
    with wave.open(str(fixture), "wb") as audio:
        audio.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
        audio.writeframes(b"\0\0" * 44100)
    task = "202408308513817850019840"
    audio_url = "https://v19-default.douyinvod.com/fixture.wav"
    replies = iter([
        response(429, {}),
        response(200, {"Code": 0, "Result": {"Status": 1}}),
        response(200, {"Code": 0, "Result": {"Status": 2, "SongDetail": {"AudioUrl": audio_url}}}),
    ])

    def query(url, *, data, **kwargs):
        assert parse_qs(urlsplit(url).query)["Action"] == ["QuerySong"]
        assert json.loads(data) == {"TaskID": task}
        return next(replies)

    def download(url, *, stream, allow_redirects, timeout):
        assert url == audio_url
        assert stream and not allow_redirects
        result = response(200, {})
        result._content = fixture.read_bytes()
        result._content_consumed = True
        return result

    monkeypatch.setattr(requests, "post", query)
    monkeypatch.setattr(requests, "get", download)
    output = tmp_path / "music.mp3"
    music_provider.wait_music(task, output)
    probe = subprocess.check_output([music_provider.settings.ffprobe, "-v", "error", "-show_streams",
                                     "-of", "json", str(output)])
    audio_stream, = json.loads(probe)["streams"]
    assert (audio_stream["codec_type"], audio_stream["codec_name"]) == ("audio", "mp3")


def test_poll_reports_terminal_failure_and_never_downloads_foreign_host(music_provider, monkeypatch, tmp_path):
    responses = iter([
        {"Status": 3, "FailureReason": {"Code": 50000001}},
        {"Status": 2, "SongDetail": {"AudioUrl": "https://other.example/track.wav"}},
    ])
    monkeypatch.setattr(music_provider, "volc_music_request", lambda *args: next(responses))
    monkeypatch.setattr(requests, "get", lambda *args, **kwargs: pytest.fail("Unexpected audio download"))
    output = tmp_path / "music.mp3"
    with pytest.raises(ProviderError, match="VOLC_MUSIC_TASK_FAILED") as failure:
        music_provider.wait_music("provider-task-id", output)
    assert failure.value.details == {"providerCode": "50000001"}
    with pytest.raises(ProviderError, match="VOLC_MUSIC_INVALID_OUTPUT_HOST"):
        music_provider.wait_music("provider-task-id", output)
    assert not output.exists()
