import signal
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from fashion_runway import worker
from fashion_runway.config import Settings
from fashion_runway.repository import Repository
from fashion_runway.worker import execute_command


def test_checkpoint_failure_after_terminal_business_commit_keeps_worker_alive(monkeypatch):
    class Repository:
        command = {"id": "command", "kind": "start", "payload": {}}

        def check(self):
            return {"id": "run", "model_snapshot": {"mode": "mock"}}

        def one(self, *_):
            return {"status": "SUCCEEDED"}

        def fail(self, *_args, **_kwargs):
            raise AssertionError("completed business state must not be failed again")

    @contextmanager
    def saver(_settings):
        yield None

    class Graph:
        def get_state(self, _config):
            return SimpleNamespace(values={})

        def invoke(self, *_):
            raise RuntimeError("checkpoint write failed after committed wait")

    monkeypatch.setattr("fashion_runway.worker.saver", saver)
    monkeypatch.setattr("fashion_runway.worker.build_graph", lambda *_: Graph())
    execute_command(Repository(), Settings.from_env())


@pytest.mark.parametrize("command_fails", [False, True])
def test_shutdown_renews_current_lease_until_release_and_joins_heartbeat(monkeypatch, command_fails):
    handlers = {}
    signal_sent = threading.Event()
    renewed_after_stop = threading.Event()
    first_pulse = threading.Event()
    events = []

    class ActiveRepository:
        def __init__(self, _settings):
            self.pulse_thread = None

        def heartbeat(self):
            self.pulse_thread = threading.current_thread()
            if signal_sent.is_set():
                renewed_after_stop.set()
            first_pulse.set()

        def claim(self):
            events.append("claim")
            return {"id": "running"}

        def release(self):
            events.append("release")

        def close(self):
            assert self.pulse_thread and not self.pulse_thread.is_alive()
            events.append("close")

    def execute(*_args):
        assert first_pulse.wait(3)
        handlers[signal.SIGTERM](None, None)
        signal_sent.set()
        assert renewed_after_stop.wait(3)
        if command_fails:
            raise RuntimeError("execution failed")

    monkeypatch.setattr(worker.signal, "signal", handlers.__setitem__)
    monkeypatch.setattr(worker, "Repository", ActiveRepository)
    monkeypatch.setattr(worker, "saver", lambda _: nullcontext())
    monkeypatch.setattr(worker, "local_heartbeat", lambda _: None)
    monkeypatch.setattr(worker, "execute_command", execute)
    monkeypatch.setattr(worker, "HEARTBEAT_INTERVAL_SECONDS", 0.01)
    settings = replace(Settings.from_env(), enabled=True, database_url="test", concurrency=1)
    with pytest.raises(RuntimeError, match="execution failed") if command_fails else nullcontext():
        worker.run_worker(settings)
    assert events == ["claim", "release", "close"]


def test_release_serializes_with_lease_renewal(monkeypatch):
    renewal_started = threading.Event()
    release_requested = threading.Event()
    operations = []

    def renew(query, parameters):
        if "UPDATE runway_commands" in query:
            renewal_started.set()
            assert release_requested.wait(3)
            operations.append(("renew", parameters))

    def unlock(_query, parameters):
        operations.append(("unlock", parameters))

    main_connection = Mock(execute=unlock)
    pulse_connection = Mock(execute=renew)
    connect = Mock(side_effect=[main_connection, nullcontext(pulse_connection), nullcontext(pulse_connection)])
    monkeypatch.setattr("fashion_runway.repository.psycopg.connect", connect)
    settings = Settings.from_env()
    repository = Repository(settings)
    repository.command = {"id": "command", "run_id": "run", "execution_epoch": 7}

    with ThreadPoolExecutor(max_workers=1) as pool:
        heartbeat = pool.submit(repository.heartbeat)
        assert renewal_started.wait(3)
        release_requested.set()
        repository.release()
        heartbeat.result()
    repository.heartbeat()
    repository.close()
    assert operations == [("renew", ("command", settings.worker_id, 7)), ("unlock", ("run",))]
