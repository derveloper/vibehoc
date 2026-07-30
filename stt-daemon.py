import json
import os
import sys
import tempfile
import wave

import mlx_whisper


MODEL = os.environ.get("VIBEHOC_STT_MODEL", "mlx-community/whisper-large-v3-turbo")


def transcribe(wav_path: str, prompt: str | None = None) -> str:
    out = mlx_whisper.transcribe(
        wav_path,
        path_or_hf_repo=MODEL,
        language="de",
        condition_on_previous_text=False,
        initial_prompt=prompt or None,
        verbose=False,
    )
    return out.get("text", "").strip()


def warm_up() -> None:
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as temp:
        wav_path = temp.name
    try:
        with wave.open(wav_path, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(16_000)
            wav.writeframes(b"\x00\x00" * 8_000)
        transcribe(wav_path)
    finally:
        os.unlink(wav_path)


def main() -> None:
    warm_up()
    print(json.dumps({"ready": True}), flush=True)

    for raw_line in sys.stdin:
        try:
            request = json.loads(raw_line)
        except json.JSONDecodeError as error:
            print(f"Ungültige JSON-Anfrage: {error}", file=sys.stderr, flush=True)
            continue

        request_id = request.get("id") if isinstance(request, dict) else None
        try:
            wav_path = request["wav"]
            text = transcribe(wav_path, request.get("prompt"))
            response = {"id": request_id, "text": text}
        except Exception as error:
            response = {"id": request_id, "error": str(error)}
        print(json.dumps(response, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
