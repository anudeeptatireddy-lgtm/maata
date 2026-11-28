#!/usr/bin/env python3
"""
scripts/tts_server.py — a local, offline text-to-speech server for Meta's
MMS-TTS models (Telugu, Hindi, Marathi), the one genuinely-local option
found that actually supports all three of this app's languages (Kokoro's
Node.js/ONNX port, by contrast, only ships English voices — see README
"Speech providers").

LICENSE NOTE, read before using this for anything beyond the hackathon
submission: these checkpoints (facebook/mms-tts-tel, -hin, -mar) are
released under CC-BY-NC-4.0 — non-commercial use only. Fine for a
competition demo; NOT fine once/if this starts charging clinics, per the
PRD's own business model. Swap TTS_PROVIDER back to "bhashini" or "browser"
(no such restriction on either) before any commercial use.

No model weights live in this repo. `from_pretrained` downloads each
model (~145 MB) to your Hugging Face cache (~/.cache/huggingface/hub by
default) on first use, same as any other Transformers model — nothing to
commit, nothing to .gitignore, because nothing is ever written inside the
project folder.

Protocol: a plain, dependency-free HTTP server (stdlib only on the Python
side — the ML dependencies are transformers/torch/scipy, installed
separately; see .env.example and the README). POST /synthesize
{"text": "...", "language": "te"|"hi"|"mr"} -> raw WAV bytes.
GET /health -> 200 once the server is up (models load lazily per language,
on that language's first request, not all three at startup).

Run directly for local testing:
    pip install transformers torch scipy
    python3 scripts/tts_server.py
server.js spawns this itself when TTS_PROVIDER=mms; you don't normally
run it by hand.
"""

import io
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5055

MODEL_IDS = {
    "te": "facebook/mms-tts-tel",
    "hi": "facebook/mms-tts-hin",
    "mr": "facebook/mms-tts-mar",
}

# Loaded lazily, kept warm across requests — loading a ~145 MB VITS
# checkpoint on every single request would blow the PRD's own <3s latency
# target on the very first word of every single utterance.
_models = {}


def _get_model(language):
    if language not in MODEL_IDS:
        raise ValueError(f"MMS-TTS has no model for language '{language}'. Supported: {', '.join(MODEL_IDS)}")
    if language not in _models:
        # Imported lazily so the server can report a clear error (via
        # /health) if transformers/torch aren't installed, instead of
        # crashing before it can even bind the port.
        from transformers import AutoTokenizer, VitsModel

        model_id = MODEL_IDS[language]
        tokenizer = AutoTokenizer.from_pretrained(model_id)
        model = VitsModel.from_pretrained(model_id)
        model.eval()
        _models[language] = (tokenizer, model)
    return _models[language]


def _synthesize(text, language):
    import torch

    tokenizer, model = _get_model(language)
    inputs = tokenizer(text, return_tensors="pt")
    with torch.no_grad():
        output = model(**inputs).waveform
    # output: (1, num_samples) float tensor at model.config.sampling_rate
    return output.squeeze().cpu().numpy(), model.config.sampling_rate


def _wav_bytes(samples, sampling_rate):
    import numpy as np
    from scipy.io import wavfile

    buf = io.BytesIO()
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767).astype(np.int16)
    wavfile.write(buf, sampling_rate, pcm16)
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 — stdlib signature
        sys.stderr.write("[tts_server] " + (format % args) + "\n")

    def _send_json(self, status, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self._send_json(200, {"ok": True, "languages": list(MODEL_IDS), "loaded": list(_models)})
        else:
            self._send_json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if self.path != "/synthesize":
            return self._send_json(404, {"ok": False, "error": "not found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length) or b"{}")
            text = payload.get("text", "")
            language = payload.get("language", "")
            if not text or not language:
                return self._send_json(400, {"ok": False, "error": "text and language are required"})

            samples, sr = _synthesize(text, language)
            wav = _wav_bytes(samples, sr)
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav)))
            self.end_headers()
            self.wfile.write(wav)
        except ValueError as err:
            self._send_json(400, {"ok": False, "error": str(err)})
        except ModuleNotFoundError as err:
            self._send_json(
                500,
                {"ok": False, "error": f"missing Python dependency: {err}. Run: pip install transformers torch scipy"},
            )
        except Exception as err:  # noqa: BLE001 — this is a leaf process; report, don't crash the server
            self._send_json(500, {"ok": False, "error": str(err)})


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"READY {PORT}", flush=True)  # the one line server.js waits for on startup
    server.serve_forever()


if __name__ == "__main__":
    main()
