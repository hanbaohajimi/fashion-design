import pytest


@pytest.fixture(autouse=True)
def isolated_provider_mode(monkeypatch):
    monkeypatch.setenv("RUNWAY_INTEGRATION", "1")
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "mock")
