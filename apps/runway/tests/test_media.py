import json
import shutil
import subprocess

import pytest
from PIL import Image

from fashion_runway.config import Settings
from fashion_runway.media import MediaTools, run_tool


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="FFmpeg required")
def test_valid_mock_media_compose_and_audio_match(tmp_path):
    tools = MediaTools(Settings.from_env())
    image = tmp_path / "model.png"
    tools.mock_image(image, "model")
    with Image.open(image) as result:
        assert result.size == (512, 768)
    clip = tmp_path / "clip.mp4"
    tools.mock_video(image, clip)
    assert 900 <= tools.probe(clip)["duration_ms"] <= 1100
    combined = tmp_path / "combined.mp4"
    tools.compose([clip, clip], combined)
    music = tmp_path / "music.mp3"
    tools.mock_music(music, 1)
    final = tmp_path / "final.mp4"
    tools.mix(combined, music, final)
    metadata = tools.probe(final)
    assert metadata["width"] == 360
    assert metadata["height"] == 540
    assert 1900 <= metadata["duration_ms"] <= 2150
    poster = tmp_path / "poster.png"
    tools.poster(final, poster)
    assert poster.stat().st_size > 0


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="FFmpeg required")
def test_compose_keeps_the_largest_square_size_for_1080p_first_frame_video(tmp_path):
    settings = Settings.from_env()
    tools = MediaTools(settings)
    old_clip = tmp_path / "old.mp4"
    standard_clip = tmp_path / "standard.mp4"
    for clip, size, codec_args in (
        (old_clip, 960, ["-c:v", "libx264", "-pix_fmt", "yuv420p"]),
        (standard_clip, 1440, ["-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-x265-params", "pools=2:frame-threads=1:log-level=error"]),
    ):
        run_tool([
            settings.ffmpeg, "-v", "error", "-f", "lavfi", "-i", f"color=red:s={size}x{size}:r=24",
            "-frames:v", "3", *codec_args, str(clip),
        ])

    composed = tmp_path / "composed.mp4"
    tools.compose([old_clip, standard_clip], composed)
    info = subprocess.run([
        settings.ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,codec_name,pix_fmt", "-of", "json", str(composed),
    ], capture_output=True, check=True, timeout=30)
    assert json.loads(info.stdout)["streams"] == [
        {"codec_name": "h264", "width": 1440, "height": 1440, "pix_fmt": "yuv420p"}
    ]
    poster = tmp_path / "poster.png"
    tools.poster(composed, poster)
    with Image.open(poster) as image:
        for y in (0, image.height - 1):
            red, _, _ = image.convert("RGB").getpixel((image.width // 2, y))
            assert red > 200


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="FFmpeg required")
def test_compose_rejects_a_clip_without_video(tmp_path):
    tools = MediaTools(Settings.from_env())
    sound = tmp_path / "sound.mp3"
    tools.mock_music(sound, 1)
    with pytest.raises(ValueError, match="INVALID_VIDEO_DIMENSIONS"):
        tools.compose([sound], tmp_path / "composed.mp4")
