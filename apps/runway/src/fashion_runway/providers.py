"""Legacy-compatible adapters. No provider clients are constructed at import time."""

import base64
import json
import math
import re
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import requests
from PIL import Image

from .config import ARK_BASE_URL, Settings
from .media import MediaTools
from .prompts import IMPROVE, VIDEO

VOLC_MUSIC_HOST = "open.volcengineapi.com"
VOLC_MUSIC_API_VERSION = "2024-08-12"
VOLC_MUSIC_REGION = "cn-beijing"
VOLC_MUSIC_SERVICE = "imagination"
SEED_AUDIO_URL = "https://openspeech.bytedance.com/api/v3/tts/create"
SHOW_MUSIC = "原创服装走秀纯器乐，固定四拍节奏，低频有律动，编曲简洁，尾奏自然收束。"
MUSIC_BRIEF = (
    '用简洁的中文概括这场时装秀的气氛、风格和可用于纯音乐配乐的要点。'
    '只返回 JSON 对象，improved_input 是一段中文文字。'
)


class ProviderError(RuntimeError):
    def __init__(self, code: str, uncertain: bool = False, *, details=None):
        self.code = code
        self.uncertain = uncertain
        self.details = details or {}
        super().__init__(code)


def safe_provider_error(prefix: str, error: Exception) -> ProviderError:
    """Keep diagnostic status and classes, never SDK messages, URLs or response bodies."""
    response = getattr(error, "response", None)
    status = getattr(error, "status_code", None)
    if not isinstance(status, int):
        status = getattr(error, "code", None)
    if not isinstance(status, int) and response is not None:
        status = getattr(response, "status_code", None)
    details = {"causeClass": type(error).__name__}
    if error.__cause__:
        details["underlyingCauseClass"] = type(error.__cause__).__name__
    request_id = getattr(error, "request_id", None)
    if request_id is None and response is not None:
        headers = getattr(response, "headers", {})
        request_id = headers.get("x-request-id") or headers.get("request-id")
    if isinstance(request_id, str) and re.fullmatch(r"[A-Za-z0-9:_-]{1,128}", request_id):
        details["requestId"] = request_id
    if isinstance(status, int) and not isinstance(status, bool) and 100 <= status <= 599:
        details["httpStatus"] = status
        return ProviderError(f"{prefix}_HTTP_{status}", uncertain=status >= 500 or status == 408, details=details)
    if isinstance(error, (TypeError, ValueError)):
        return ProviderError(f"{prefix}_CONFIG_OR_RESPONSE_INVALID", details=details)
    return ProviderError(f"{prefix}_TRANSPORT_{type(error).__name__.upper()}", uncertain=True, details=details)


def require(value, name: str):
    if not value:
        raise ProviderError(f"PROVIDER_NOT_CONFIGURED:{name}")
    return value


def download(url: str, destination: Path, timeout: float, *, ark_video=False, volc_music=False) -> None:
    parsed = urlsplit(url)
    if parsed.scheme != "https":
        raise ProviderError("PROVIDER_DOWNLOAD_REQUIRES_HTTPS")
    strict = ark_video or volc_music
    if strict:
        kind = "VIDEO" if ark_video else "VOLC_MUSIC"
        suffixes = (".volces.com",) if ark_video else (".douyinvod.com", ".volces.com")
        if parsed.username or parsed.password or parsed.port or not (parsed.hostname or "").endswith(suffixes):
            raise ProviderError(f"{kind}_INVALID_OUTPUT_HOST")
    try:
        with requests.get(url, timeout=timeout, stream=True, allow_redirects=not strict) as response:
            if strict and response.status_code != 200:
                raise ProviderError(f"{kind}_DOWNLOAD_HTTP_{response.status_code}", uncertain=True)
            response.raise_for_status()
            with destination.open("wb") as output:
                size = 0
                for chunk in response.iter_content(1024 * 1024):
                    size += len(chunk)
                    if strict and size > 100 * 1024 * 1024:
                        raise ProviderError(f"{kind}_DOWNLOAD_TOO_LARGE")
                    output.write(chunk)
    except requests.RequestException as error:
        raise ProviderError("PROVIDER_DOWNLOAD_FAILED") from error


class Providers:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.tools = MediaTools(settings)

    def improve(self, prompt: str) -> str:
        if self.settings.mode == "mock":
            return f"MOCK / TEST ONLY. Fashion runway concept: {prompt}"
        require(self.settings.llm_key, "llm")
        if not self.settings.legacy:
            return self.amux_improve(prompt)
        from openai import OpenAI
        try:
            client = OpenAI(api_key=self.settings.llm_key, base_url=self.settings.llm_base_url, timeout=self.settings.request_timeout, max_retries=0)
            response = client.chat.completions.create(model=self.settings.llm_model, messages=[{"role": "system", "content": IMPROVE}, {"role": "user", "content": prompt}], response_format={"type": "json_object"})
            result = json.loads(response.choices[0].message.content or "{}").get("improved_input")
            if not isinstance(result, str) or not result.strip():
                raise ProviderError("LLM_EMPTY_RESULT")
            return result
        except ProviderError:
            raise
        except Exception as error:
            raise safe_provider_error("LLM", error) from error

    def request_json(self, operation, url, headers, payload=None):
        try:
            response = requests.request("GET" if payload is None else "POST", url, headers=headers,
                                        json=payload, allow_redirects=False, timeout=self.settings.request_timeout)
            if 300 <= response.status_code < 400:
                raise ProviderError(f"{operation}_HTTP_{response.status_code}")
            if response.status_code >= 400:
                details = {"httpStatus": response.status_code}
                try:
                    code = (response.json().get("error") or {}).get("code")
                    if isinstance(code, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,96}", code):
                        details["providerCode"] = code
                except (ValueError, AttributeError):
                    pass
                if url.startswith(ARK_BASE_URL + "/") and details.get("providerCode") == "ModelNotOpen":
                    raise ProviderError("ARK_MODEL_NOT_OPEN", details=details)
                raise ProviderError(f"{operation}_HTTP_{response.status_code}",
                                    uncertain=response.status_code >= 500 or response.status_code == 408, details=details)
            try:
                result = response.json()
                if not isinstance(result, dict):
                    raise ValueError("Expected a provider response object")
            except ValueError as error:
                # A successful HTTP submission with an unreadable receipt may already be producing a video.
                if operation == "VIDEO_SUBMIT":
                    raise ProviderError("VIDEO_SUBMISSION_ID_MISSING", uncertain=True) from error
                raise
            return result
        except ProviderError:
            raise
        except Exception as error:
            raise safe_provider_error(operation, error) from error

    def amux_improve(self, prompt: str, instructions: str = IMPROVE) -> str:
        result = self.request_json("LLM", self.settings.llm_base_url.rstrip("/") + "/messages",
                                   {"x-api-key": self.settings.llm_key, "anthropic-version": "2023-06-01"}, {
            "model": self.settings.llm_model,
            "max_tokens": 2000,
            "system": instructions,
            "messages": [{"role": "user", "content": prompt}],
            "output_config": {"effort": "low", "format": {"type": "json_schema", "schema": {
                "type": "object", "required": ["improved_input"], "additionalProperties": False,
                "properties": {"improved_input": {"type": "string"}},
            }}},
        })
        if result.get("stop_reason") in {"max_tokens", "refusal"}:
            raise ProviderError("LLM_INCOMPLETE_RESULT")
        blocks = result.get("content") or []
        reply = "".join(part["text"] for part in blocks
                        if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str))
        try:
            fields = json.loads(reply)
        except ValueError as error:
            raise ProviderError("LLM_INVALID_JSON") from error
        value = fields.get("improved_input") if isinstance(fields, dict) else None
        if isinstance(value, str) and value.strip():
            return value.strip()
        raise ProviderError("LLM_EMPTY_RESULT")

    def image(self, prompt: str, references: list[Path], destination: Path, kind: str, index: int = 0) -> None:
        if self.settings.mode == "mock":
            self.tools.mock_image(destination, kind, index)
            return
        require(self.settings.image_key, "image")
        if not self.settings.legacy:
            self.seedream_image(prompt, references, destination)
            return
        from google import genai
        from google.genai import types
        opened = []
        try:
            client = genai.Client(api_key=self.settings.image_key, vertexai=True,
                                  http_options=types.HttpOptions(base_url=self.settings.image_base_url, timeout=int(self.settings.request_timeout * 1000), retry_options=types.HttpRetryOptions(attempts=1)))
            opened = [Image.open(path) for path in references]
            result = client.models.generate_content(model=self.settings.image_model, contents=[*opened, prompt], config=types.GenerateContentConfig(response_modalities=["IMAGE"], image_config=types.ImageConfig(aspect_ratio="1:1", image_size="1K")))
            for candidate in result.candidates or []:
                for part in candidate.content.parts or []:
                    if part.inline_data and part.inline_data.data:
                        data = part.inline_data.data
                        destination.write_bytes(base64.b64decode(data) if isinstance(data, str) else data)
                        with Image.open(destination) as image:
                            image.convert("RGB").save(destination, "PNG")
                        return
            raise ProviderError("IMAGE_EMPTY_RESULT")
        except ProviderError:
            raise
        except Exception as error:
            raise safe_provider_error("IMAGE", error) from error
        finally:
            for image in opened:
                image.close()

    @staticmethod
    def inline_image(path: Path) -> str:
        data = path.read_bytes()
        try:
            with Image.open(path) as image:
                fmt = {"PNG": "png", "JPEG": "jpeg", "WEBP": "webp"}.get(image.format)
        except OSError as error:
            raise ProviderError("IMAGE_INVALID_INPUT") from error
        if not fmt or len(data) >= 30 * 1024 * 1024:
            raise ProviderError("IMAGE_INVALID_INPUT")
        return f"data:image/{fmt};base64," + base64.b64encode(data).decode("ascii")

    def seedream_image(self, prompt, references, destination):
        payload = {
            "model": self.settings.image_model, "prompt": prompt, "size": "1024x1024",
            "response_format": "b64_json", "output_format": "png", "background": "opaque",
            "watermark": False,
        }
        if references:
            payload["image"] = [self.inline_image(path) for path in references]
        result = self.request_json("IMAGE", ARK_BASE_URL + "/images/generations",
                                   {"Authorization": f"Bearer {self.settings.image_key}"}, payload)
        images = result.get("data") or []
        encoded = images[0].get("b64_json") if images else None
        if not encoded:
            raise ProviderError("IMAGE_EMPTY_RESULT")
        try:
            destination.write_bytes(base64.b64decode(encoded, validate=True))
            with Image.open(destination) as image:
                image.load()
                if image.format != "PNG":
                    image.convert("RGB").save(destination, "PNG")
        except Exception as error:
            raise ProviderError("IMAGE_INVALID_RESULT") from error

    def inspect_scale(self, image: Path) -> str:
        require(self.settings.vision_key, "vision")
        from openai import OpenAI
        try:
            client = OpenAI(api_key=self.settings.vision_key, base_url=self.settings.vision_base_url,
                            timeout=self.settings.request_timeout, max_retries=0)
            response = client.chat.completions.create(model=self.settings.vision_model, temperature=0, max_tokens=30,
                messages=[{"role": "system", "content": "You check runway photos. Decide if the central model is proportional to the surrounding audience. Reply with a single token: PASS if the size looks consistent; TOO_BIG if the model is noticeably larger than the audience."},
                          {"role": "user", "content": [{"type": "text", "text": "Check size ratio of the model vs audience."},
                              {"type": "image_url", "image_url": {"url": "data:image/png;base64," + base64.b64encode(image.read_bytes()).decode("ascii"), "detail": "low"}}]}])
            result = (response.choices[0].message.content or "").strip().upper()
            if result not in {"PASS", "TOO_BIG"}:
                raise ProviderError("VISION_EMPTY_OR_INVALID_FEEDBACK")
            return result
        except ProviderError:
            raise
        except Exception as error:
            raise safe_provider_error("VISION", error) from error

    def submit_video(self, image: Path) -> str:
        if not self.settings.legacy:
            require(self.settings.ark_key, "video")
            result = self.request_json("VIDEO_SUBMIT", ARK_BASE_URL + "/contents/generations/tasks",
                                       {"Authorization": f"Bearer {self.settings.ark_key}"}, {
                "model": self.settings.video_model,
                "content": [
                    {"type": "text", "text": VIDEO},
                    {"type": "image_url", "role": "first_frame", "image_url": {"url": self.inline_image(image)}},
                ],
                "resolution": self.settings.video_resolution, "ratio": "adaptive", "duration": 5,
                "generate_audio": False, "watermark": False,
            })
            task_id = result.get("id")
            if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,180}", task_id):
                raise ProviderError("VIDEO_SUBMISSION_ID_MISSING", uncertain=True)
            return task_id
        require(self.settings.volc_ak and self.settings.volc_sk, "video")
        from volcengine.visual.VisualService import VisualService
        try:
            service = VisualService()
            service.set_ak(self.settings.volc_ak)
            service.set_sk(self.settings.volc_sk)
            response = service.cv_sync2async_submit_task({"req_key": self.settings.video_req_key, "prompt": VIDEO, "seed": -1,
                                                         "frames": self.settings.video_frames, "binary_data_base64": [base64.b64encode(image.read_bytes()).decode("ascii")]})
            task_id = (response.get("data") or {}).get("task_id")
            if not task_id:
                code = response.get("code")
                suffix = f"_{code}" if isinstance(code, int) or isinstance(code, str) and code.isdigit() else ""
                raise ProviderError("VIDEO_SUBMIT_REJECTED" + suffix)
            return str(task_id)
        except ProviderError:
            raise
        except Exception as error:
            raise safe_provider_error("VIDEO_SUBMIT", error) from error

    def wait_video(self, task_id: str, destination: Path, check=lambda: None) -> None:
        if not self.settings.legacy:
            self.wait_ark_video(task_id, destination, check)
            return
        from volcengine.visual.VisualService import VisualService
        service = VisualService()
        service.set_ak(self.settings.volc_ak)
        service.set_sk(self.settings.volc_sk)
        started = time.monotonic()
        while time.monotonic() - started < self.settings.video_timeout:
            check()
            try:
                response = service.cv_sync2async_get_result({"req_key": self.settings.video_req_key, "task_id": task_id})
                data = response.get("data") or {}
                status = str(data.get("status", "")).lower()
                if status == "done" and data.get("video_url"):
                    download(data["video_url"], destination, self.settings.request_timeout)
                    self.tools.probe(destination)
                    return
                if status in {"failed", "error", "not_found", "expired"}:
                    raise ProviderError(f"VIDEO_{status.upper()}")
            except ProviderError:
                raise
            except Exception as error:
                raise safe_provider_error("VIDEO_POLL", error) from error
            time.sleep(self.settings.poll_interval)
        raise ProviderError("VIDEO_POLL_TIMEOUT")

    def wait_ark_video(self, task_id, destination, check):
        require(self.settings.ark_key, "video")
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,180}", task_id):
            raise ProviderError("VIDEO_INVALID_TASK_ID")
        deadline = time.monotonic() + self.settings.video_timeout
        while time.monotonic() < deadline:
            check()
            try:
                result = self.request_json("VIDEO_POLL", ARK_BASE_URL + "/contents/generations/tasks/" + task_id,
                                           {"Authorization": f"Bearer {self.settings.ark_key}"})
            except ProviderError as error:
                if not error.uncertain and error.details.get("httpStatus") != 429:
                    raise
                time.sleep(self.settings.poll_interval)
                continue
            status = result.get("status")
            if status == "succeeded":
                url = (result.get("content") or {}).get("video_url")
                if not isinstance(url, str):
                    raise ProviderError("VIDEO_EMPTY_RESULT")
                download(url, destination, self.settings.request_timeout, ark_video=True)
                self.tools.probe(destination)
                return
            if status in {"failed", "expired", "canceled", "cancelled"}:
                code = (result.get("error") or {}).get("code")
                details = {"providerCode": code} if isinstance(code, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,96}", code) else {}
                raise ProviderError("VIDEO_" + status.upper(), details=details)
            time.sleep(self.settings.poll_interval)
        raise ProviderError("VIDEO_POLL_TIMEOUT", uncertain=True)

    def volc_music_request(self, action: str, payload: dict) -> dict:
        from volcengine.auth.SignerV4 import SignerV4
        from volcengine.base.Request import Request
        from volcengine.Credentials import Credentials

        settings = self.settings
        require(settings.music_volc_ak and settings.music_volc_sk, "music")
        request = Request()
        request.schema, request.method, request.host, request.path = "https", "POST", VOLC_MUSIC_HOST, "/"
        request.headers = {"Host": VOLC_MUSIC_HOST, "Content-Type": "application/json"}
        request.query = {"Action": action, "Version": VOLC_MUSIC_API_VERSION}
        request.body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        SignerV4.sign(request, Credentials(
            settings.music_volc_ak, settings.music_volc_sk, VOLC_MUSIC_SERVICE, VOLC_MUSIC_REGION,
        ))
        try:
            response = requests.post(request.build(), headers=request.headers, data=request.body.encode("utf-8"),
                                     timeout=settings.request_timeout, allow_redirects=False)
        except requests.RequestException as error:
            raise safe_provider_error("VOLC_MUSIC", error) from error

        status = response.status_code
        details = {"httpStatus": status}
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict):
            meta = body.get("ResponseMetadata")
            if isinstance(meta, dict):
                self.safe_music_detail(details, meta.get("RequestId"), "requestId")
                meta_error = meta.get("Error")
                if isinstance(meta_error, dict):
                    self.safe_music_detail(details, meta_error.get("Code"), "providerCode")
            if "providerCode" not in details and body.get("Code") not in (None, 0):
                self.safe_music_detail(details, body["Code"], "providerCode")
        if status != 200:
            raise ProviderError(f"VOLC_MUSIC_HTTP_{status}", uncertain=status == 408 or status >= 500, details=details)
        if "providerCode" in details or (isinstance(body, dict) and body.get("Code") not in (0, None)):
            raise ProviderError("VOLC_MUSIC_REQUEST_REJECTED", details=details)
        if not isinstance(body, dict) or body.get("Code") != 0 or not isinstance(body.get("Result"), dict):
            raise ProviderError("VOLC_MUSIC_INVALID_RESPONSE", uncertain=True, details=details)
        return body["Result"]

    @staticmethod
    def safe_music_detail(details: dict, value, name: str) -> None:
        if isinstance(value, (str, int)) and re.fullmatch(r"[A-Za-z0-9:_.-]{1,128}", str(value)):
            details[name] = str(value)

    def submit_music(self, prompt: str, seconds: float) -> str:
        require(self.settings.music_configured(), "music")
        description = prompt.strip()[:700]
        if not re.search(r"[\u3400-\u9fff]", description):
            if self.settings.llm_key and not self.settings.legacy:
                description = self.amux_improve(description, MUSIC_BRIEF)[:700]
            else:
                description = ""
        text = SHOW_MUSIC + (f" 走秀的风格和场景是：{description}" if description else "")
        duration = min(120, max(30, math.ceil(seconds)))
        action = "GenBGMForTime" if self.settings.music_volc_billing == "postpaid" else "GenBGM"
        result = self.volc_music_request(action, {
            "Text": text,
            "Duration": duration,
            "Version": self.settings.music_model,
            # The segment length has priority over durations mentioned in the user's brief.
            "Segments": [{"Name": "inst", "Duration": duration}],
        })
        task_id = result.get("TaskID")
        if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,180}", task_id):
            raise ProviderError("VOLC_MUSIC_TASK_ID_MISSING", uncertain=True)
        return task_id

    def wait_music(self, task_id: str, destination: Path, check=lambda: None) -> None:
        deadline = time.monotonic() + self.settings.music_timeout
        while time.monotonic() < deadline:
            check()
            try:
                result = self.volc_music_request("QuerySong", {"TaskID": task_id})
            except ProviderError as error:
                if not error.uncertain and error.details.get("httpStatus") != 429:
                    raise
            else:
                status = result.get("Status")
                if status == 2:
                    song = result.get("SongDetail")
                    url = song.get("AudioUrl") if isinstance(song, dict) else None
                    if not isinstance(url, str):
                        raise ProviderError("VOLC_MUSIC_EMPTY_RESULT")
                    raw = destination.with_suffix(".source")
                    download(url, raw, self.settings.request_timeout, volc_music=True)
                    check()
                    self.tools.encode_music(raw, destination)
                    return
                if status == 3:
                    details = {}
                    failure = result.get("FailureReason")
                    if isinstance(failure, dict):
                        self.safe_music_detail(details, failure.get("Code"), "providerCode")
                    raise ProviderError("VOLC_MUSIC_TASK_FAILED", details=details)
                if status not in (0, 1):
                    raise ProviderError("VOLC_MUSIC_INVALID_TASK_STATUS", uncertain=True)
            time.sleep(min(self.settings.poll_interval, max(0, deadline - time.monotonic())))
        raise ProviderError("VOLC_MUSIC_POLL_TIMEOUT", uncertain=True)

    def seed_audio_music(self, prompt: str, destination: Path, seconds: float) -> dict:
        key = require(self.settings.music_seed_audio_key, "seed_audio")
        duration = min(120, max(1, round(seconds, 1)))
        text_prompt = (
            f"时装秀纯器乐配乐，约 {duration:g} 秒。"
            "从第一拍开始演奏，电子底鼓和合成器低音组成稳健的四拍节奏，"
            "叠加清亮拨弦与细碎高帽，现代、利落，尾音自然收束。"
            "全段只有乐器演奏，无任何人声、演唱、歌词、念白、脚步、观众或环境声。"
            f"以下是用于选取曲风的秀场视觉描述：{prompt.strip()[:1800]}。"
            "直接输出器乐配乐，不朗读描述。"
        )
        try:
            response = requests.post(
                SEED_AUDIO_URL,
                headers={"X-Api-Key": key, "X-Api-Request-Id": str(uuid.uuid4())},
                json={
                    "model": self.settings.music_model,
                    "text_prompt": text_prompt,
                    "audio_config": {"format": "wav", "sample_rate": 44100},
                },
                timeout=self.settings.music_timeout,
                allow_redirects=False,
            )
        except requests.RequestException as error:
            raise safe_provider_error("SEED_AUDIO", error) from error

        status = response.status_code
        details = {"httpStatus": status}
        self.safe_music_detail(details, response.headers.get("X-Tt-Logid"), "requestId")
        try:
            result = response.json()
        except ValueError:
            result = None
        code = result.get("code") if isinstance(result, dict) else None
        if code not in (None, 0, 20000000):
            self.safe_music_detail(details, code, "providerCode")
        if status != 200:
            raise ProviderError(f"SEED_AUDIO_HTTP_{status}", uncertain=status == 408 or status >= 500,
                                details=details)
        if code not in (None, 0, 20000000):
            raise ProviderError("SEED_AUDIO_REQUEST_REJECTED", details=details)
        encoded = result.get("audio") if isinstance(result, dict) else None
        if not isinstance(encoded, str) or not encoded or len(encoded) > 64 * 1024 * 1024:
            raise ProviderError("SEED_AUDIO_INVALID_RESULT", uncertain=True, details=details)
        try:
            contents = base64.b64decode(encoded, validate=True)
        except ValueError as error:
            raise ProviderError("SEED_AUDIO_INVALID_RESULT", uncertain=True, details=details) from error
        raw = destination.with_suffix(".wav")
        raw.write_bytes(contents)
        self.tools.encode_music(raw, destination)
        evidence = {}
        if "requestId" in details:
            evidence["providerLogId"] = details["requestId"]
        original_duration = result.get("original_duration")
        if type(original_duration) in {float, int} and 0 < original_duration <= 120:
            evidence["originalDurationSeconds"] = original_duration
        return evidence

    def music(self, prompt: str, destination: Path, seconds: float) -> dict | None:
        if self.settings.mode == "mock":
            self.tools.mock_music(destination, seconds)
            return
        if self.settings.music_provider == "seed_audio":
            return self.seed_audio_music(prompt, destination, seconds)
        require(self.settings.music_key, "music")
        try:
            response = requests.post(self.settings.music_base_url.rstrip("/") + "/v1/music_generation",
                                     headers={"Authorization": f"Bearer {self.settings.music_key}"},
                                     json={"model": self.settings.music_model, "prompt": f"Instrumental fashion runway background music. {prompt}"[:2000], "is_instrumental": True,
                                           "output_format": "hex", "audio_setting": {"sample_rate": 44100, "bitrate": 256000, "format": "mp3"}}, timeout=self.settings.request_timeout)
            if response.status_code != 200:
                raise ProviderError(f"MUSIC_HTTP_{response.status_code}", uncertain=response.status_code >= 500 or response.status_code == 408, details={"httpStatus": response.status_code})
            result = response.json()
            if result.get("base_resp", {}).get("status_code", -1) != 0:
                code = result.get("base_resp", {}).get("status_code")
                suffix = f"_{code}" if isinstance(code, int) else ""
                raise ProviderError("MUSIC_REQUEST_REJECTED" + suffix)
            data = result.get("data") or {}
            if data.get("audio"):
                destination.write_bytes(bytes.fromhex(data["audio"]))
            elif data.get("audio_url"):
                download(data["audio_url"], destination, self.settings.request_timeout)
            else:
                raise ProviderError("MUSIC_EMPTY_RESULT")
            if self.tools.probe(destination)["duration_ms"] <= 0:
                raise ProviderError("MUSIC_INVALID_RESULT")
        except ProviderError:
            raise
        except requests.RequestException as error:
            raise safe_provider_error("MUSIC", error) from error
        except Exception as error:
            raise ProviderError("MUSIC_RESPONSE_INVALID") from error
