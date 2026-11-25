import copy
import hashlib
import shutil
import uuid
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import pytest

from fashion_runway.config import Settings
from fashion_runway.pipeline import Pipeline
from fashion_runway.providers import ProviderError


class MemoryRepository:
    """Test-only repository; production always uses PostgreSQL."""
    def __init__(self):
        self.record = {"id": "run", "project_id": "project", "stage": "prepare", "status": "QUEUED",
                       "pending_input": None, "input_snapshot": {"prompt": "green runway", "modelCount": 2, "withMusic": True, "inputs": []},
                       "model_snapshot": {"mode": "mock"}, "state": {}}
        self.command = {"id": "start", "kind": "start", "execution_epoch": 1}
        self.attempts = {}
        self.media_records = {}

    def check(self):
        return copy.deepcopy(self.record)

    def run(self, _):
        return self.check()

    def update_run(self, _, **values):
        self.record.update({key: copy.deepcopy(value) for key, value in values.items() if key != "pending"})
        self.record["pending_input"] = copy.deepcopy(values.get("pending"))

    def attempt(self, _, key):
        return self.attempts.get(key)

    def latest_attempt(self, _, key):
        for operation in reversed(self.attempts):
            if operation == key or operation.startswith(key + ":retry:"):
                return self.attempts[operation]
        return None

    def begin_attempt(self, _, key, stage, provider, inputs):
        self.attempts[key] = {"id": key, "operation_key": key, "stage": stage, "provider": provider,
                              "status": "RUNNING", "input": inputs, "provider_data": {}, "output_media_ids": []}
        return self.attempts[key]

    def update_attempt(self, attempt_id, **values):
        self.attempts[attempt_id].update(copy.deepcopy(values))

    def media(self, media_id):
        return self.media_records[media_id]

    def save_media(self, record):
        self.media_records[record["id"]] = record

    def save_media_and_complete(self, record, attempt_id):
        self.save_media(record)
        self.update_attempt(attempt_id, status="SUCCEEDED", output_media_ids=[record["id"]])

    def one(self, *_):
        return None


class LocalStorage:
    def __init__(self, root):
        self.root = root

    @contextmanager
    def workspace(self):
        import tempfile
        with tempfile.TemporaryDirectory(dir=self.root) as folder:
            yield Path(folder)

    def upload(self, path, project, run, media_id, _mime):
        key = f"runway/{project}/{run}/{media_id}{path.suffix}"
        target = self.root / key
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
        return key, "digest", target.stat().st_size

    def exists(self, key):
        return (self.root / key).exists()

    def head(self, key):
        path = self.root / key
        if not path.exists():
            return None
        return {"ContentLength": path.stat().st_size, "ContentType": "video/mp4"}

    def download(self, key, path):
        shutil.copyfile(self.root / key, path)


def action(pipeline, repository, kind, **values):
    repository.command = {"id": str(uuid.uuid4()), "kind": kind, "execution_epoch": 1}
    payload = {"kind": kind, "interruptId": (repository.record["pending_input"] or {}).get("interruptId"), **values}
    pipeline.apply_action(payload)


def stored_cut(tmp_path, repo, media_id, kind):
    path = tmp_path / f"{media_id}.mp4"
    path.write_bytes(b"existing-video")
    key, digest, size = LocalStorage(tmp_path).upload(path, "project", "run", media_id, "video/mp4")
    record = {"id": media_id, "run_id": "run", "project_id": "project", "kind": kind, "mime_type": "video/mp4",
              "object_key": key, "size_bytes": size, "sha256": digest}
    repo.save_media(record)
    return record


@pytest.mark.parametrize("stage", ["compose", "music", "finished"])
def test_disabled_music_preserves_requested_soundtrack_until_user_accepts_silent_cut(tmp_path, stage):
    repo = MemoryRepository()
    repo.record.update(stage=stage, state={"mediaByStage": {"video": ["shot"], "silent_video": ["silent"], "poster": ["cover"]}})
    stored_cut(tmp_path, repo, "silent", "silent_video")
    pipeline = Pipeline(replace(Settings.from_env(), music_enabled=False), repo, LocalStorage(tmp_path))
    with pytest.raises(ProviderError, match="RUNWAY_MUSIC_DISABLED"):
        pipeline.advance()
    assert repo.record["stage"] == "music"
    assert repo.record["state"]["mediaByStage"]["silent_video"] == ["silent"]
    assert not repo.attempts
    action(pipeline, repo, "keep_silent")
    pipeline.advance()
    assert repo.record["status"] == "SUCCEEDED"
    assert repo.record["state"]["keepSilent"]
    assert not repo.record["state"]["mediaByStage"]["final_video"]


def test_music_retry_finishes_local_work_after_provider_is_disabled(tmp_path, monkeypatch):
    repo = MemoryRepository()
    repo.record.update(stage="music", state={"mediaByStage": {"silent_video": ["cut"], "music": ["approved-audio"], "poster": ["cover"]}})
    stored_cut(tmp_path, repo, "mixed", "final_video")
    pipeline = Pipeline(replace(Settings.from_env(), music_enabled=False), repo, LocalStorage(tmp_path))
    def local_mix(_run, state):
        state["mediaByStage"]["final_video"] = ["mixed"]
    monkeypatch.setattr(pipeline, "music", local_mix)
    pipeline.advance()
    assert repo.record["status"] == "SUCCEEDED"
    assert repo.record["state"]["mediaByStage"]["final_video"] == ["mixed"]


@pytest.mark.parametrize("kind", ["silent_video", "final_video"])
@pytest.mark.parametrize("fault", ["missing", "empty", "truncated", "timeout", "metadata"])
def test_delivery_checks_object_before_success_and_retries_same_file(tmp_path, monkeypatch, kind, fault):
    repo = MemoryRepository()
    storage = LocalStorage(tmp_path)
    pipeline = Pipeline(Settings.from_env(), repo, storage)
    record = stored_cut(tmp_path, repo, "selected", kind)
    path = tmp_path / record["object_key"]
    original = path.read_bytes()
    repo.record.update(stage="finished", state={"mediaByStage": {kind: ["selected"]}, "keepSilent": kind == "silent_video"})
    head = storage.head
    if fault == "missing":
        path.unlink()
    elif fault in {"empty", "truncated"}:
        path.write_bytes(original[:0 if fault == "empty" else 2])
    elif fault == "timeout":
        def offline(_key):
            raise TimeoutError("offline")
        monkeypatch.setattr(storage, "head", offline)
    else:
        monkeypatch.setattr(storage, "head", lambda _key: {})
    expected = "RUNWAY_DELIVERY_STORAGE_UNAVAILABLE" if fault in {"timeout", "metadata"} else "RUNWAY_DELIVERY_FILE_UNAVAILABLE"
    with pytest.raises(ValueError, match=expected):
        pipeline.advance()
    assert repo.record["status"] != "SUCCEEDED"
    assert repo.record["state"]["mediaByStage"][kind] == ["selected"]
    path.write_bytes(original)
    monkeypatch.setattr(storage, "head", head)
    action(pipeline, repo, "retry")
    pipeline.advance()
    assert repo.record["status"] == "SUCCEEDED"
    assert repo.record["state"]["mediaByStage"][kind] == ["selected"]
    assert not repo.attempts


@pytest.mark.parametrize("change", [{"project_id": "other"}, {"run_id": "other"}, {"mime_type": "audio/mpeg"},
                                     {"kind": "video"}, {"size_bytes": 0}, {"object_key": "runway/project/other/mixed.mp4"}])
def test_delivery_rejects_foreign_or_invalid_rows_before_storage(tmp_path, monkeypatch, change):
    repo = MemoryRepository()
    record = stored_cut(tmp_path, repo, "mixed", "final_video")
    repo.save_media({**record, **change})
    repo.record.update(stage="finished", state={"mediaByStage": {"final_video": ["mixed"]}})
    storage = LocalStorage(tmp_path)
    monkeypatch.setattr(storage, "head", lambda _key: pytest.fail("out-of-scope storage read"))
    with pytest.raises(ValueError, match="RUNWAY_DELIVERY_FILE_UNAVAILABLE"):
        Pipeline(Settings.from_env(), repo, storage).advance()
    assert repo.record["status"] != "SUCCEEDED"


def test_delivery_uses_frozen_silent_request_and_ignores_leftover_mix(tmp_path):
    repo = MemoryRepository()
    repo.record["input_snapshot"]["withMusic"] = False
    repo.record.update(stage="finished", state={"mediaByStage": {"silent_video": ["correct"], "final_video": ["stale"]}})
    stored_cut(tmp_path, repo, "correct", "silent_video")
    pipeline = Pipeline(Settings.from_env(), repo, LocalStorage(tmp_path))
    pipeline.advance()
    assert repo.record["status"] == "SUCCEEDED"
    assert repo.record["state"]["mediaByStage"]["silent_video"] == ["correct"]
    assert repo.record["state"]["mediaByStage"]["final_video"] == []


def test_delivery_retry_does_not_generate_music_when_final_id_is_lost(tmp_path, monkeypatch):
    repo = MemoryRepository()
    repo.record.update(stage="finished", status="FAILED", state={
        "errorCode": "RUNWAY_DELIVERY_FILE_UNAVAILABLE", "mediaByStage": {"silent_video": ["cut"], "final_video": []}})
    pipeline = Pipeline(replace(Settings.from_env(), music_enabled=True), repo, LocalStorage(tmp_path))
    monkeypatch.setattr(pipeline, "music", lambda *_: pytest.fail("delivery retry cannot submit a soundtrack"))
    action(pipeline, repo, "retry")
    with pytest.raises(ValueError, match="RUNWAY_DELIVERY_FILE_UNAVAILABLE"):
        pipeline.advance()
    assert repo.record["stage"] == "finished"
    assert not repo.attempts


def test_review_edit_and_pairing_preserve_history(tmp_path):
    repo = MemoryRepository()
    pipeline = Pipeline(Settings.from_env(), repo, LocalStorage(tmp_path))
    pending = pipeline.advance()
    assert pending["stage"] == "prepare"
    assert len(pending["mediaIds"]) == 5
    old = pending["mediaIds"][0]
    action(pipeline, repo, "edit", mediaId=old, instruction="make green")
    replacement = pipeline.advance()
    assert old not in replacement["mediaIds"]
    assert old in repo.media_records
    assert replacement["interruptId"] != pending["interruptId"]
    action(pipeline, repo, "confirm")
    pair = pipeline.advance()
    assert pair["kind"] == "pair"
    with pytest.raises(ValueError, match="PAIRING_MEDIA_INVALID"):
        action(pipeline, repo, "pair", pairings=[{"modelMediaId": "wrong", "clothMediaId": "wrong"}])
    action(pipeline, repo, "pair", pairings=[{"modelMediaId": pair["models"][0], "clothMediaId": pair["clothes"][0]}])
    assert pipeline.advance()["stage"] == "tryon"


def test_incomplete_generation_resumes_remaining_images(tmp_path):
    repo = MemoryRepository()
    pipeline = Pipeline(Settings.from_env(), repo, LocalStorage(tmp_path))
    original = pipeline.providers.image
    calls = []

    def failing(prompt, references, destination, kind, index=0):
        calls.append((kind, index))
        if len(calls) == 2:
            raise ProviderError("TEST_TRANSIENT")
        original(prompt, references, destination, kind, index)

    pipeline.providers.image = failing
    with pytest.raises(ProviderError):
        pipeline.advance()
    assert len(repo.record["state"]["mediaByStage"]["model"]) == 1
    pipeline.providers.image = original
    pending = pipeline.advance()
    assert len(repo.record["state"]["mediaByStage"]["model"]) == 2
    assert len(pending["mediaIds"]) == 5


def test_edit_retry_reuses_image_committed_before_review_state_failed(tmp_path, monkeypatch):
    repo = MemoryRepository()
    pipeline = Pipeline(Settings.from_env(), repo, LocalStorage(tmp_path))
    pending = pipeline.advance()
    original = pending["mediaIds"][0]
    payload = {"kind": "edit", "interruptId": pending["interruptId"], "mediaId": original, "instruction": "green"}
    repo.command.update(id="first-edit", kind="edit")

    def interrupted(*_args, **_kwargs):
        raise OSError("review state write interrupted")

    with monkeypatch.context() as patch:
        patch.setattr(pipeline, "persist", interrupted)
        with pytest.raises(OSError, match="review state"):
            pipeline.apply_action(payload)
    edited = repo.attempt("run", "edit:first-edit")["output_media_ids"][0]
    assert original in repo.record["state"]["mediaByStage"]["model"]
    monkeypatch.setattr(repo, "one", lambda *_: {"id": "first-edit", "payload": payload})
    monkeypatch.setattr(pipeline.providers, "image", lambda *_: pytest.fail("edit was already generated"))
    action(pipeline, repo, "retry")
    assert repo.record["state"]["mediaByStage"]["model"][0] == edited


def test_live_uncertain_call_requires_explicit_retry(tmp_path, monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    repo = MemoryRepository()
    pipeline = Pipeline(Settings.from_env(), repo, LocalStorage(tmp_path))
    run, state = pipeline.current()
    repo.begin_attempt("run", "model:0", "model", "legacy_google_gateway", {})
    with pytest.raises(ProviderError) as error:
        pipeline.attempt(run, state, "model:0", "model", "legacy_google_gateway", {})
    assert error.value.uncertain
    state["retryNonce"] = "explicit-request"
    repo.command.update(id=state["retryNonce"], kind="retry")
    attempt, done = pipeline.attempt(run, state, "model:0", "model", "legacy_google_gateway", {})
    assert not done
    assert attempt["operation_key"] == "model:0:retry:explicit-request"
    # A new operation started by this retry may also be interrupted in flight.
    pipeline.attempt(run, state, "model:1", "model", "legacy_google_gateway", {})
    with pytest.raises(ProviderError, match="PREVIOUS_SUBMISSION_UNCERTAIN"):
        pipeline.attempt(run, state, "model:1", "model", "legacy_google_gateway", {})
    repo.command.update(kind="confirm", id="later-review")
    repo.begin_attempt("run", "model:2", "model", "legacy_google_gateway", {})
    with pytest.raises(ProviderError, match="PREVIOUS_SUBMISSION_UNCERTAIN"):
        pipeline.attempt(run, state, "model:2", "model", "legacy_google_gateway", {})


def test_uploaded_object_recovered_without_second_generation(tmp_path):
    class InterruptedStorage(LocalStorage):
        uploads = 0

        def upload(self, *args):
            result = super().upload(*args)
            self.uploads += 1
            if self.uploads == 1:
                raise OSError("simulated crash after successful upload")
            return result

    repository = MemoryRepository()
    storage = InterruptedStorage(tmp_path)
    pipeline = Pipeline(Settings.from_env(), repository, storage)
    calls = []
    original = pipeline.providers.image

    def generate(*args):
        calls.append(args[3:])
        return original(*args)

    pipeline.providers.image = generate
    with pytest.raises(OSError):
        pipeline.advance()
    assert not repository.record["state"]["mediaByStage"]["model"]
    pending = pipeline.advance()
    assert pending["stage"] == "prepare"
    assert len(calls) == 5  # 2 models + 2 garments + 1 background, with no repeated first model.
    assert len(repository.media_records) == 5
    assert storage.uploads == 5
    recovered = repository.media(pending["mediaIds"][0])
    original_bytes = (tmp_path / recovered["object_key"]).read_bytes()
    assert recovered["sha256"] == hashlib.sha256(original_bytes).hexdigest()
    assert recovered["size_bytes"] == len(original_bytes)


@pytest.mark.parametrize("failure,new_submission", [("VIDEO_FAILED", True), ("VIDEO_EXPIRED", True), ("VIDEO_POLL_TIMEOUT", False), ("VIDEO_POLL_FAILED", False), ("PROVIDER_DOWNLOAD_FAILED", False)])
def test_video_retry_distinguishes_terminal_task_from_poll_failure(tmp_path, failure, new_submission):
    repository = MemoryRepository()
    pipeline = Pipeline(Settings.from_env(), repository, LocalStorage(tmp_path))
    run, state = pipeline.current()
    attempt = repository.begin_attempt("run", "video:0", "video", "jimeng", {})
    attempt.update(status="FAILED", provider_job_id="original-provider-task", error_code=failure)
    state["retryNonce"] = "explicit-retry"
    repository.command.update(id=state["retryNonce"], kind="retry")
    selected, _ = pipeline.attempt(run, state, "video:0", "video", "jimeng", {})
    if new_submission:
        assert selected["operation_key"] == "video:0:retry:explicit-retry"
        assert not selected.get("provider_job_id")
    else:
        assert selected["provider_job_id"] == "original-provider-task"
        assert selected["operation_key"] == "video:0"


@pytest.mark.parametrize("legacy", [False, True])
def test_video_resumes_accepted_retry_without_resubmitting_its_source(tmp_path, monkeypatch, legacy):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    repository = MemoryRepository()
    settings = replace(Settings.from_env(), legacy=legacy)
    pipeline = Pipeline(settings, repository, LocalStorage(tmp_path))
    run, state = pipeline.current()
    provider = "jimeng" if legacy else "ark"
    initial = repository.begin_attempt("run", "video:0", "video", provider, {})
    initial.update(status="FAILED", provider_job_id="expired-task", error_code="VIDEO_EXPIRED")
    accepted = repository.begin_attempt("run", "video:0:retry:first", "video", provider, {})
    accepted.update(status="NEEDS_ATTENTION", provider_job_id="accepted-task", error_code="VIDEO_POLL_TIMEOUT")
    state["retryNonce"] = "second"
    repository.command.update(id=state["retryNonce"], kind="retry")
    polled = []

    def wait_video(task, _destination, _check):
        polled.append(task)
        raise ProviderError("VIDEO_POLL_TIMEOUT", uncertain=True)

    monkeypatch.setattr(pipeline.providers, "wait_video", wait_video)
    with pytest.raises(ProviderError, match="VIDEO_POLL_TIMEOUT"):
        pipeline.video(run, state, 0, "source-already-submitted")
    assert polled == ["accepted-task"]
    assert len(repository.attempts) == 2
    accepted.update(status="SUCCEEDED", output_media_ids=["finished-video"])
    assert pipeline.video(run, state, 0, "source-already-submitted") == "finished-video"
    assert polled == ["accepted-task"]


def test_volc_music_resumes_latest_accepted_task_on_retry(tmp_path, monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "live")
    monkeypatch.setenv("RUNWAY_MUSIC_PROVIDER", "volcengine")
    settings = Settings.from_env()
    repository = MemoryRepository()
    storage = LocalStorage(tmp_path)
    pipeline = Pipeline(settings, repository, storage)
    run, state = pipeline.current()
    failed = repository.begin_attempt("run", "music:generate", "music", "volcengine", {})
    failed.update(status="FAILED", provider_job_id="failed-task", error_code="VOLC_MUSIC_TASK_FAILED")
    state["retryNonce"] = "first-retry"
    repository.command.update(id=state["retryNonce"], kind="retry")
    submissions = []

    def submit_music(prompt, duration):
        submissions.append((prompt, duration))
        return "accepted-task"

    def interrupt_poll(task, output, check):
        latest = repository.latest_attempt("run", "music:generate")
        assert latest["provider_job_id"] == task
        raise ProviderError("VOLC_MUSIC_POLL_TIMEOUT", uncertain=True)

    monkeypatch.setattr(pipeline.providers, "submit_music", submit_music)
    monkeypatch.setattr(pipeline.providers, "wait_music", interrupt_poll)
    with pytest.raises(ProviderError, match="VOLC_MUSIC_POLL_TIMEOUT"):
        pipeline.generate_music(run, state, tmp_path / "interrupted.mp3", 5)

    resumed = Pipeline(settings, repository, storage)
    state["retryNonce"] = "second-retry"
    repository.command.update(id=state["retryNonce"], kind="retry")

    def resume_poll(task, output, check):
        assert task == "accepted-task"
        resumed.tools.mock_music(output, 1)

    monkeypatch.setattr(resumed.providers, "submit_music", submit_music)
    monkeypatch.setattr(resumed.providers, "wait_music", resume_poll)
    ids = resumed.generate_music(run, state, tmp_path / "music.mp3", 5)
    assert submissions == [("green runway", 5)]
    assert len(repository.attempts) == 2
    assert repository.media(ids[0])["source"]["provider"] == "volcengine"


def test_selective_fork_regenerates_only_missing_ordered_slots(tmp_path):
    repository = MemoryRepository()
    pipeline = Pipeline(Settings.from_env(), repository, LocalStorage(tmp_path))
    pipeline.advance()
    action(pipeline, repository, "confirm")
    pairing = pipeline.advance()
    action(pipeline, repository, "pair", pairings=[{"modelMediaId": pairing["models"][i], "clothMediaId": pairing["clothes"][i]} for i in range(2)])
    pipeline.advance()
    action(pipeline, repository, "confirm")
    pipeline.advance()
    retained = repository.record["state"]["mediaByStage"]["storyboard"][1]
    repository.record["state"]["mediaByStage"]["storyboard"][0] = None
    repository.record["pending_input"] = None
    repository.attempts = {key: value for key, value in repository.attempts.items() if not key.startswith("storyboard:")}
    calls = []
    original_image = pipeline.providers.image

    def image(*args):
        calls.append(args[-1])
        return original_image(*args)

    pipeline.providers.image = image
    pending = pipeline.advance()
    assert calls == [0]
    assert pending["mediaIds"][1] == retained
    repository.record["state"]["mediaByStage"]["video"] = [None, "retained-video"]
    action(pipeline, repository, "confirm")
    video_calls = []

    def video(_run, _state, index, image_id):
        video_calls.append((index, image_id))
        return "new-video"

    class StopBeforeCompose(Exception):
        pass

    original_persist = pipeline.persist

    def persist(*args, **kwargs):
        if kwargs.get("stage") == "compose":
            raise StopBeforeCompose()
        return original_persist(*args, **kwargs)

    pipeline.video = video
    pipeline.persist = persist
    with pytest.raises(StopBeforeCompose):
        pipeline.advance()
    assert video_calls == [(0, pending["mediaIds"][0])]
    assert repository.record["state"]["mediaByStage"]["video"] == ["new-video", "retained-video"]
