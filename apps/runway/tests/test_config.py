import pytest

from fashion_runway.config import SEEDREAM_MODEL, Settings, postgres_dsn
from fashion_runway.contracts import Action, Draft
from fashion_runway.worker import captured_settings


def test_prisma_schema_removed_without_losing_ssl():
    assert postgres_dsn("postgresql://user:pass@localhost/db?schema=public&sslmode=require") == "postgresql://user:pass@localhost/db?sslmode=require"


def test_blank_optional_values_use_defaults(monkeypatch):
    monkeypatch.setenv("RUNWAY_DATABASE_URL", "")
    monkeypatch.setenv("DATABASE_URL", "postgresql://local/db?schema=public")
    monkeypatch.setenv("RUNWAY_TEMP_DIR", "")
    settings = Settings.from_env()
    assert settings.database_url == "postgresql://local/db"
    assert settings.image_model == SEEDREAM_MODEL
    assert str(settings.temp_dir)


@pytest.mark.parametrize(("key_name", "pipeline"), [("ARK_API_KEY", None), ("RUNWAY_IMAGE_API_KEY", "runway-v1")])
def test_snapshot_keeps_model_selection_and_not_credentials(monkeypatch, key_name, pipeline):
    monkeypatch.setenv(key_name, "private-test-value")
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    settings = Settings.from_env()
    frozen = captured_settings(settings, {"mode": "live", "imageModel": "previous-model", "pipelineVersion": pipeline})
    assert frozen.image_model == "previous-model"
    assert frozen.image_key == "private-test-value"
    assert "private-test-value" not in str(settings.model_snapshot())
    assert "private-test-value" not in str(settings.capabilities())


def test_daily_environment_defaults_to_live_and_rejects_mock(monkeypatch):
    monkeypatch.delenv("RUNWAY_INTEGRATION")
    monkeypatch.delenv("RUNWAY_PROVIDER_MODE")
    assert Settings.from_env().mode == "live"
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "mock")
    with pytest.raises(ValueError, match="isolated test"):
        Settings.from_env()


def test_run_snapshot_cannot_escalate_mock_worker_to_live(monkeypatch):
    from fashion_runway.repository import ExecutionStopped

    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "mock")
    with pytest.raises(ExecutionStopped, match="PROVIDER_MODE_MISMATCH"):
        captured_settings(Settings.from_env(), {"mode": "live"})
    assert captured_settings(Settings.from_env(), {"mode": None}).mode == "mock"


def test_volc_music_requires_its_own_access_key_pair(monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    monkeypatch.setenv("RUNWAY_MUSIC_ENABLED", "true")
    monkeypatch.setenv("RUNWAY_MUSIC_PROVIDER", "volcengine")
    monkeypatch.setenv("ARK_API_KEY", "ark-fixture")
    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_AK", "ak-fixture")
    monkeypatch.delenv("RUNWAY_MUSIC_VOLC_SK", raising=False)
    settings = Settings.from_env()
    assert settings.capabilities()["video"]
    assert not settings.capabilities()["music"]

    monkeypatch.setenv("RUNWAY_MUSIC_VOLC_SK", "sk-fixture")
    settings = Settings.from_env()
    assert settings.capabilities()["music"]
    assert settings.model_snapshot()["music"] == "v5.0"
    assert "sk-fixture" not in str(settings.model_snapshot())
    captured = captured_settings(settings, {"mode": "live", "musicProvider": "volcengine", "musicModel": "v5.0",
                                           "musicVolcBilling": "prepaid"})
    assert captured.music_volc_billing == "prepaid"
    old = captured_settings(settings, {"mode": "live", "musicModel": "music-2.6"})
    assert (old.music_provider, old.music_model) == ("minimax", "music-2.6")


def test_provider_mode_whitespace_matches_api_normalization(monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", " LiVe ")
    assert Settings.from_env().mode == "live"


@pytest.mark.parametrize(("setting", "enabled"), [(None, True), ("", True), ("false", False)])
def test_music_defaults_to_enabled_and_respects_explicit_disable(monkeypatch, setting, enabled):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    monkeypatch.setenv("RUNWAY_MUSIC_PROVIDER", "minimax")
    if setting is None:
        monkeypatch.delenv("RUNWAY_MUSIC_ENABLED", raising=False)
    else:
        monkeypatch.setenv("RUNWAY_MUSIC_ENABLED", setting)
    monkeypatch.setenv("RUNWAY_MUSIC_API_KEY", "")
    assert Settings.from_env().music_enabled is enabled
    assert not Settings.from_env().capabilities()["music"]
    monkeypatch.setenv("RUNWAY_MUSIC_API_KEY", "music-fixture")
    assert Settings.from_env().capabilities()["music"] is enabled


@pytest.mark.parametrize("value", ["public;DROP SCHEMA public", "a-b", "UPPER"])
def test_checkpoint_schema_is_identifier(monkeypatch, value):
    monkeypatch.setenv("RUNWAY_CHECKPOINT_SCHEMA", value)
    with pytest.raises(ValueError):
        Settings.from_env()


def test_contract_defaults_and_required_action_fields():
    assert Draft(prompt="show").modelCount == 6
    assert not Draft(prompt="show").withMusic
    with pytest.raises(ValueError):
        Draft(prompt="show", modelCount=0)
    with pytest.raises(ValueError):
        Action(kind="edit", requestKey="key", expectedVersion=1)
    with pytest.raises(ValueError):
        Action(kind="pair", requestKey="key", expectedVersion=1, pairings=[])
    assert Action(kind="confirm", requestKey="key", expectedVersion=1, interruptId="pending").kind == "confirm"
