"""Real PostgreSQL + checkpoint saver + S3 + FFmpeg; remote AI alone is mocked."""

import json
import os
import subprocess
import uuid
from dataclasses import replace

import psycopg
import pytest
from psycopg.types.json import Jsonb

from fashion_runway.checkpoints import saver
from fashion_runway.config import Settings
from fashion_runway.media import MediaTools, ObjectStorage, file_sha256
from fashion_runway.pipeline import Pipeline
from fashion_runway.providers import ProviderError, Providers
from fashion_runway.repository import ExecutionStopped, LostLease, Repository
from fashion_runway.worker import execute_command

pytestmark = [pytest.mark.integration, pytest.mark.skipif(os.getenv("RUNWAY_INTEGRATION") != "1", reason="isolated integration environment required")]


@pytest.fixture
def environment(monkeypatch):
    monkeypatch.setenv("RUNWAY_PROVIDER_MODE", "mock")
    monkeypatch.setenv("RUNWAY_ENABLED", "true")
    monkeypatch.setenv("RUNWAY_MUSIC_ENABLED", "true")
    settings = Settings.from_env()
    repository = Repository(settings)
    user, workspace, project, show, run = [str(uuid.uuid4()) for _ in range(5)]
    connection = repository.connection
    connection.execute("INSERT INTO users(id,email) VALUES(%s,%s)", (user, f"runway-{user}@example.invalid"))
    connection.execute("INSERT INTO workspaces(id,name,owner_id) VALUES(%s,'runway test',%s)", (workspace, user))
    connection.execute("INSERT INTO projects(id,ws_id,name,updated_at) VALUES(%s,%s,'runway test',CURRENT_TIMESTAMP)", (project, workspace))
    draft = {"prompt": "A calm green runway", "modelCount": 2, "withMusic": True, "inputs": []}
    connection.execute("INSERT INTO runway_shows(id,project_id,owner_id,title,draft,request_key) VALUES(%s,%s,%s,'runway test',%s,%s)", (show, project, user, Jsonb(draft), str(uuid.uuid4())))
    connection.execute("INSERT INTO runway_runs(id,show_id,project_id,user_id,input_snapshot,model_snapshot,request_key) VALUES(%s,%s,%s,%s,%s,%s,%s)", (run, show, project, user, Jsonb(draft), Jsonb({"mode": "mock"}), str(uuid.uuid4())))
    with saver(settings, initialize=True):
        pass
    data = {"settings": settings, "repository": repository, "user": user, "workspace": workspace, "project": project, "show": show, "run": run}
    yield data
    repository = data["repository"]
    connection = repository.connection
    keys = connection.execute("SELECT object_key FROM runway_media WHERE project_id=%s", (project,)).fetchall()
    storage = ObjectStorage(settings)
    for row in keys:
        storage.client.delete_object(Bucket=settings.s3_bucket, Key=row["object_key"])
    connection.execute("DELETE FROM projects WHERE id=%s", (project,))
    connection.execute("DELETE FROM workspaces WHERE id=%s", (workspace,))
    connection.execute("DELETE FROM users WHERE id=%s", (user,))
    repository.close()


def submit(environment, kind="start", **payload):
    repository = environment["repository"]
    command = str(uuid.uuid4())
    repository.connection.execute("INSERT INTO runway_commands(id,run_id,kind,payload,request_key) VALUES(%s,%s,%s,%s,%s)",
                                  (command, environment["run"], kind, Jsonb({"actorUserId": environment["user"], **payload}), command))
    repository.connection.execute("UPDATE runway_runs SET status='QUEUED' WHERE id=%s", (environment["run"],))
    assert repository.claim()["id"] == command
    execute_command(repository, environment["settings"])
    repository.release()
    return repository.run(environment["run"])


@pytest.mark.parametrize("music_outage", [False, True], ids=["with_music", "explicit_silent"])
def test_postgres_restart_review_and_complete(environment, music_outage, tmp_path):
    run = submit(environment)
    assert run["status"] == "WAITING_INPUT", run["state"]
    assert run["pending_input"]["stage"] == "prepare"
    # Construct a new Python repository and graph to prove progress is not process memory.
    original = environment["repository"]
    environment["repository"] = Repository(environment["settings"])
    original.close()
    run = submit(environment, "confirm", interruptId=run["pending_input"]["interruptId"])
    assert run["pending_input"]["kind"] == "pair"
    pending = run["pending_input"]
    run = submit(environment, "pair", interruptId=pending["interruptId"], pairings=[{"modelMediaId": pending["models"][i], "clothMediaId": pending["clothes"][i]} for i in range(2)])
    assert run["pending_input"]["stage"] == "tryon"
    run = submit(environment, "confirm", interruptId=run["pending_input"]["interruptId"])
    assert run["pending_input"]["stage"] == "storyboard"
    if music_outage:
        environment["settings"] = replace(environment["settings"], music_enabled=False)
    run = submit(environment, "confirm", interruptId=run["pending_input"]["interruptId"])
    if music_outage:
        assert run["status"] == "FAILED"
        assert run["stage"] == "music"
        assert run["state"]["errorCode"] == "RUNWAY_MUSIC_DISABLED"
        silent_cut = run["state"]["mediaByStage"]["silent_video"]
        assert len(silent_cut) == 1
        run = submit(environment, "keep_silent")
        assert run["state"]["keepSilent"]
        assert run["state"]["mediaByStage"]["silent_video"] == silent_cut
    assert run["status"] == "SUCCEEDED", run["state"]
    assert run["stage"] == "finished"
    assert len(run["state"]["mediaByStage"]["video"]) == 2
    assert bool(run["state"]["mediaByStage"]["final_video"]) == (not music_outage)
    kind = "silent_video" if music_outage else "final_video"
    media_id = run["state"]["mediaByStage"][kind][-1]
    record = environment["repository"].connection.execute(
        "SELECT object_key, size_bytes, sha256, duration_ms FROM runway_media WHERE id=%s AND run_id=%s AND kind=%s",
        (media_id, run["id"], kind),
    ).fetchone()
    saved = tmp_path / "delivery.mp4"
    ObjectStorage(environment["settings"]).download(record["object_key"], saved)
    assert saved.stat().st_size == record["size_bytes"] > 0
    assert file_sha256(saved) == record["sha256"]
    probe = subprocess.run([environment["settings"].ffprobe, "-v", "error", "-show_streams", "-show_format",
                            "-of", "json", str(saved)], capture_output=True, check=True, timeout=30)
    info = json.loads(probe.stdout)
    video = next(stream for stream in info["streams"] if stream["codec_type"] == "video")
    # Both mock shots are 360×540. Composition keeps the largest input canvas.
    assert (video["codec_name"], video["width"], video["height"]) == ("h264", 360, 540)
    assert video["pix_fmt"] == "yuv420p"
    assert [stream["codec_name"] for stream in info["streams"] if stream["codec_type"] == "audio"] == ([] if music_outage else ["aac"])
    assert abs(float(info["format"]["duration"]) * 1000 - record["duration_ms"]) < 50
    events = environment["repository"].connection.execute("SELECT sequence FROM runway_events WHERE run_id=%s ORDER BY sequence", (run["id"],)).fetchall()
    assert [event["sequence"] for event in events] == list(range(1, len(events) + 1))


def test_revoked_project_stops_execution(environment):
    repository = environment["repository"]
    repository.connection.execute("UPDATE projects SET archived=true WHERE id=%s", (environment["project"],))
    run = submit(environment)
    assert run["status"] == "CANCELED"
    assert run["state"]["errorCode"] == "PROJECT_ACCESS_REVOKED"
    assert not repository.connection.execute("SELECT id FROM runway_media WHERE run_id=%s", (run["id"],)).fetchall()


def test_project_archive_fences_an_in_flight_result(environment):
    repository = environment["repository"]
    run_id = environment["run"]
    command = str(uuid.uuid4())
    repository.connection.execute(
        "INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)",
        (command, run_id, command),
    )
    assert repository.claim()["id"] == command
    assert repository.check()["status"] == "QUEUED"
    attempt = repository.begin_attempt(run_id, "test:in-flight", "prepare", "mock", {})

    def publish():
        repository.update_run(run_id, status="SUCCEEDED", stage="finished", state={})

    try:
        # This simulates publishing after a provider call that passed the earlier
        # access check. It must wait for the concurrent API project update.
        with psycopg.connect(environment["settings"].database_url) as api:
            api.execute("UPDATE projects SET archived=true WHERE id=%s", (environment["project"],))
            repository.connection.execute("SET lock_timeout = '250ms'")
            with pytest.raises(psycopg.errors.LockNotAvailable):
                publish()
        repository.connection.execute("RESET lock_timeout")

        with pytest.raises(ExecutionStopped, match="PROJECT_ACCESS_REVOKED"):
            publish()
        with pytest.raises(ExecutionStopped, match="PROJECT_ACCESS_REVOKED"):
            repository.update_attempt(attempt["id"], status="SUCCEEDED")

        assert repository.run(run_id)["event_sequence"] == 0
        assert repository.attempt(run_id, "test:in-flight")["status"] == "RUNNING"
        execute_command(repository, environment["settings"])
        assert repository.run(run_id)["status"] == "CANCELED"
        assert repository.run(run_id)["state"]["errorCode"] == "PROJECT_ACCESS_REVOKED"
        assert repository.one("SELECT status FROM runway_commands WHERE id=%s", (command,))["status"] == "CANCELED"
    finally:
        repository.release()


@pytest.mark.parametrize("kind,fault", [("silent_video", "missing"), ("final_video", "truncated"), ("final_video", "transient")])
def test_delivery_receipt_recovers_the_verified_private_file(environment, tmp_path, monkeypatch, kind, fault):
    from botocore.exceptions import EndpointConnectionError

    settings = environment["settings"]
    storage, tools = ObjectStorage(settings), MediaTools(settings)
    db = environment["repository"].connection
    run, project, media_id = environment["run"], environment["project"], str(uuid.uuid4())
    image, movie = tmp_path / "model.png", tmp_path / "cut.mp4"
    tools.mock_image(image, "model")
    tools.mock_video(image, movie)
    key, digest, length = storage.upload(movie, project, run, media_id, "video/mp4")
    db.execute("""INSERT INTO runway_media(id,run_id,project_id,kind,mime_type,original_name,object_key,size_bytes,sha256)
                  VALUES(%s,%s,%s,%s,'video/mp4','delivery.mp4',%s,%s,%s)""", (media_id, run, project, kind, key, length, digest))
    db.execute("UPDATE runway_runs SET status='FAILED',stage=%s,state=%s WHERE id=%s",
               ("music" if kind == "silent_video" else "finished", Jsonb({"mediaByStage": {kind: [media_id]}}), run))
    if fault == "missing":
        storage.client.delete_object(Bucket=settings.s3_bucket, Key=key)
    elif fault == "truncated":
        storage.client.put_object(Bucket=settings.s3_bucket, Key=key, Body=movie.read_bytes()[:32], ContentType="video/mp4")
    with monkeypatch.context() as patch:
        if fault == "transient":
            def unavailable(_self, _key):
                raise EndpointConnectionError(endpoint_url="http://storage.test")
            patch.setattr(ObjectStorage, "head", unavailable)
        rejected = submit(environment, "keep_silent" if kind == "silent_video" else "retry")
    assert (rejected["status"], rejected["stage"], rejected["finished_at"]) == ("FAILED", "finished", None)
    assert rejected["state"]["errorCode"] == ("RUNWAY_DELIVERY_STORAGE_UNAVAILABLE" if fault == "transient" else "RUNWAY_DELIVERY_FILE_UNAVAILABLE")
    assert rejected["state"]["mediaByStage"][kind] == [media_id]
    if fault != "transient":
        storage.upload(movie, project, run, media_id, "video/mp4")
    verified = submit(environment, "retry")
    assert verified["status"] == "SUCCEEDED" and verified["finished_at"]
    assert verified["state"]["mediaByStage"][kind] == [media_id]
    assert len(db.execute("SELECT id FROM runway_media WHERE run_id=%s", (run,)).fetchall()) == 1
    assert not db.execute("SELECT id FROM runway_step_attempts WHERE run_id=%s", (run,)).fetchall()
    downloaded = tmp_path / "download.mp4"
    storage.download(key, downloaded)
    assert downloaded.stat().st_size == length and file_sha256(downloaded) == digest


@pytest.mark.parametrize("cancel,uncertain,expected_status", [
    (True, False, "CANCELED"),
    (True, True, "CANCELED"),
    (False, True, "NEEDS_ATTENTION"),
    (False, False, "FAILED"),
])
def test_edit_provider_failure_after_cancel(environment, monkeypatch, cancel, uncertain, expected_status):
    prepared = submit(environment)
    pending = prepared["pending_input"]
    repository = environment["repository"]

    def fail_during_edit(*_args):
        if cancel:
            # Another connection commits the user's cancel request while the provider is running.
            with psycopg.connect(environment["settings"].database_url) as api:
                api.execute("UPDATE runway_runs SET cancel_requested_at=CURRENT_TIMESTAMP WHERE id=%s", (prepared["id"],))
        raise ProviderError("IMAGE_EDIT_FAILED", uncertain=uncertain)

    monkeypatch.setattr(Providers, "image", fail_during_edit)
    run = submit(environment, "edit", interruptId=pending["interruptId"],
                 mediaId=pending["mediaIds"][0], instruction="change collar")
    command = repository.one("SELECT status, error_code FROM runway_commands WHERE run_id=%s AND kind='edit'", (run["id"],))
    event = repository.one("SELECT data FROM runway_events WHERE run_id=%s ORDER BY sequence DESC LIMIT 1", (run["id"],))
    code = "CANCEL_REQUESTED" if cancel else "IMAGE_EDIT_FAILED"
    assert run["status"] == expected_status
    assert run["state"]["errorCode"] == code
    assert run["pending_input"] == (None if cancel else pending)
    assert (run["finished_at"] is not None) == cancel
    assert command == {"status": "CANCELED" if cancel else "FAILED", "error_code": code}
    assert event["data"] == {"status": expected_status, "code": code}


def test_other_account_cannot_resume_project_execution(environment):
    repository = environment["repository"]
    member = str(uuid.uuid4())
    repository.connection.execute("INSERT INTO users(id,email) VALUES(%s,%s)", (member, f"legacy-{member}@example.invalid"))
    try:
        run = submit(environment, actorUserId=member)
        assert run["status"] == "CANCELED"
        assert run["state"]["errorCode"] == "PROJECT_ACCESS_REVOKED"
        assert not repository.connection.execute("SELECT id FROM runway_media WHERE run_id=%s", (run["id"],)).fetchall()
    finally:
        repository.connection.execute("DELETE FROM users WHERE id=%s", (member,))


@pytest.mark.parametrize("payload,allowed", [({}, True), ({"actorUserId": None}, False)])
def test_only_an_absent_actor_inherits_the_run_owner(environment, payload, allowed):
    repository = environment["repository"]
    command = str(uuid.uuid4())
    repository.connection.execute("INSERT INTO runway_commands(id,run_id,kind,payload,request_key) VALUES(%s,%s,'start',%s,%s)",
                                  (command, environment["run"], Jsonb(payload), command))
    assert repository.claim()["id"] == command
    try:
        if allowed:
            assert repository.check() == repository.run(environment["run"])
        else:
            with pytest.raises(ExecutionStopped, match="PROJECT_ACCESS_REVOKED"):
                repository.check()
    finally:
        repository.release()


def test_execution_epoch_fences_stale_result(environment):
    repository = environment["repository"]
    command = str(uuid.uuid4())
    repository.connection.execute("INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)", (command, environment["run"], command))
    assert repository.claim()
    repository.connection.execute("UPDATE runway_commands SET execution_epoch=execution_epoch+1 WHERE id=%s", (command,))
    with pytest.raises(LostLease, match="COMMAND_LEASE_LOST"):
        repository.check()
    with pytest.raises(LostLease):
        repository.update_run(environment["run"], status="SUCCEEDED", stage="finished", state={})
    repository.release()


def test_upload_to_metadata_crash_recovers_without_resubmit(environment):
    repository = environment["repository"]
    command = str(uuid.uuid4())
    repository.connection.execute("INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)", (command, environment["run"], command))
    assert repository.claim()
    pipeline = Pipeline(environment["settings"], repository)
    original_save = repository.save_media_and_complete

    def crash(*_):
        raise OSError("injected termination after S3 upload before database registration")

    repository.save_media_and_complete = crash
    with pytest.raises(OSError):
        pipeline.advance()
    assert not repository.connection.execute("SELECT id FROM runway_media WHERE run_id=%s", (environment["run"],)).fetchall()
    repository.save_media_and_complete = original_save
    repository.release()
    repository.connection.execute("UPDATE runway_commands SET lease_until=CURRENT_TIMESTAMP-interval '1 second' WHERE id=%s", (command,))
    assert repository.claim()["execution_epoch"] == 2
    recovered = Pipeline(environment["settings"], repository)
    original_image = recovered.providers.image
    calls = []

    def count(*args):
        calls.append(args[3])
        return original_image(*args)

    recovered.providers.image = count
    assert recovered.advance()["stage"] == "prepare"
    assert len(calls) == 4  # The first model is recovered from private S3, not regenerated.
    assert repository.one("SELECT count(*) AS count FROM runway_media WHERE run_id=%s", (environment["run"],))["count"] == 5
    repository.release()


def test_locked_expired_run_does_not_starve_other_queued_run(environment):
    first = environment["repository"]
    first_id = str(uuid.uuid4())
    first.connection.execute("INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)", (first_id, environment["run"], first_id))
    assert first.claim()["id"] == first_id
    first.connection.execute("UPDATE runway_commands SET lease_until=CURRENT_TIMESTAMP-interval '1 second' WHERE id=%s", (first_id,))
    second_run, second_command = str(uuid.uuid4()), str(uuid.uuid4())
    first.connection.execute("""INSERT INTO runway_runs(id,show_id,project_id,user_id,input_snapshot,request_key)
        SELECT %s,show_id,project_id,user_id,input_snapshot,%s FROM runway_runs WHERE id=%s""", (second_run, second_run, environment["run"]))
    first.connection.execute("INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)", (second_command, second_run, second_command))
    second = Repository(environment["settings"])
    try:
        assert second.claim()["id"] == second_command
    finally:
        second.release()
        second.close()
        first.release()


def test_mock_worker_skips_live_run_and_claims_matching_mode(environment):
    repository = environment["repository"]
    live_command = str(uuid.uuid4())
    repository.connection.execute("UPDATE runway_runs SET model_snapshot=%s WHERE id=%s", (Jsonb({"mode": "live"}), environment["run"]))
    repository.connection.execute("INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)", (live_command, environment["run"], live_command))
    mock_run, mock_command = str(uuid.uuid4()), str(uuid.uuid4())
    repository.connection.execute("""INSERT INTO runway_runs(id,show_id,project_id,user_id,input_snapshot,model_snapshot,request_key)
        SELECT %s,show_id,project_id,user_id,input_snapshot,%s,%s FROM runway_runs WHERE id=%s""", (mock_run, Jsonb({"mode": "mock"}), mock_run, environment["run"]))
    repository.connection.execute("INSERT INTO runway_commands(id,run_id,kind,request_key) VALUES(%s,%s,'start',%s)", (mock_command, mock_run, mock_command))
    try:
        claimed = repository.claim()
        assert claimed["id"] == mock_command
        untouched = repository.one("SELECT status,execution_epoch FROM runway_commands WHERE id=%s", (live_command,))
        assert untouched == {"status": "QUEUED", "execution_epoch": 0}
    finally:
        repository.release()
