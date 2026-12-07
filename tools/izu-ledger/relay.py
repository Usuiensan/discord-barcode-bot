#!/usr/bin/env python3
"""Izu receipt AI relay: forwards a receipt image to Gemini vision.

Runs on VM102 so the existing Gemini key stays in
/etc/youtube-mp4-proxy/{config,secrets}.env and is never copied to
CT100. CT100 authenticates with a dedicated relay token. Images are
processed in memory only and never stored or logged.
"""
import base64
import hmac
import json
import os
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PROMPT = """日本の小売店レシート画像から情報を抽出し、JSONだけを出力してください。
{"store": 店名またはnull, "date": "YYYY-MM-DD HH:MM"またはnull, "total": 税込の支払合計金額(整数)またはnull, "items":[{"name":商品名,"unitPrice":単価整数またはnull,"qty":個数整数,"subtotal":小計整数またはnull}]}
注意:
- totalは実際に支払う税込合計。「合計」「お会計」「請求金額」等の行の金額を使う。
- 小計・消費税額・お預かり・お釣り・ポイント・残高・カード番号等をtotalにしない。
- 明細は購入商品だけ。値引き行は負の金額の明細として含める。
- 単価が印字されていない場合はunitPriceをnullにし、subtotalにその行の金額を入れる。
- 読めない項目は推測で埋めずnullにする。明細が読めなければitemsは空配列。"""

def load_env():
    env = {}
    for path in ("/etc/youtube-mp4-proxy/config.env",
                 "/etc/youtube-mp4-proxy/secrets.env",
                 "/etc/izu-ai-relay.env"):
        try:
            with open(path) as f:
                for line in f:
                    line = line.strip()
                    if "=" in line and not line.startswith("#"):
                        k, v = line.split("=", 1)
                        env[k.strip()] = v.strip().strip('"').strip("'")
        except FileNotFoundError:
            pass
    return env

ENV = load_env()
TOKEN = ENV.get("IZU_AI_RELAY_TOKEN", "")
PORT = int(ENV.get("IZU_AI_RELAY_PORT", "8791"))
HOST = ENV.get("IZU_AI_RELAY_HOST", "192.168.68.100")

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # never log paths, headers, or bodies

    def send_json(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"ok": True})
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/receipt":
            return self.send_json(404, {"error": "not found"})
        auth = self.headers.get("authorization", "")
        if not TOKEN or not hmac.compare_digest(auth, f"Bearer {TOKEN}"):
            return self.send_json(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > 7 * 1024 * 1024:
            return self.send_json(413, {"error": "too large"})
        try:
            req = json.loads(self.rfile.read(length))
            mime = req["mimeType"]
            data = req["imageBase64"]
            if mime not in ("image/jpeg", "image/png", "image/webp"):
                raise ValueError("mime")
            base64.b64decode(data, validate=True)
        except Exception:
            return self.send_json(400, {"error": "bad request"})
        model = ENV.get("IZU_AI_MODEL") or ENV.get("GEMINI_MODEL") or "gemini-3.1-flash-lite"
        body = json.dumps({
            "contents": [{"parts": [{"text": PROMPT},
                                    {"inline_data": {"mime_type": mime, "data": data}}]}],
            "generationConfig": {"response_mime_type": "application/json", "temperature": 0},
        }).encode()
        greq = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            data=body,
            headers={"Content-Type": "application/json",
                     "x-goog-api-key": ENV.get("GEMINI_API_KEY", "")})
        try:
            with urllib.request.urlopen(greq, timeout=45) as r:
                j = json.load(r)
            text = "".join(p.get("text", "")
                           for p in j["candidates"][0]["content"]["parts"])
            result = json.loads(text)
            if not isinstance(result, dict):
                raise ValueError("shape")
            self.send_json(200, result)
        except urllib.error.HTTPError as e:
            self.send_json(502, {"error": f"gemini HTTP {e.code}"})
        except Exception:
            self.send_json(502, {"error": "gemini request failed"})

if __name__ == "__main__":
    if not TOKEN or not ENV.get("GEMINI_API_KEY"):
        raise SystemExit("IZU_AI_RELAY_TOKEN and GEMINI_API_KEY are required")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
