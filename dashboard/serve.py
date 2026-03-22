#!/usr/bin/env python3
"""本地静态服务：提供看板并列出父目录中符合命名规则的 CSV（按日期取最新）。"""
from __future__ import annotations

import json
import os
import re
import sys
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen

# 看板目录 = 本脚本所在目录；数据 CSV 放在上一级（随手记账本/）
ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT.parent
PORT = int(os.environ.get("PORT", "8765"))

# 匹配：随手记账本20260322.csv 或 名称末尾 8 位日期
DATE_IN_NAME = re.compile(r"(\d{8})\.csv$", re.IGNORECASE)
PREFIX_PATTERN = re.compile(r"随手记账本.*\.csv$", re.IGNORECASE)
FX_BASE_OK = re.compile(r"^[A-Z]{3}$")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), format % args))

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/data-files":
            self.send_cors_json(self.list_csv_files())
            return
        if parsed.path == "/api/raw-csv":
            qs = parse_qs(parsed.query)
            name = (qs.get("name") or [""])[0]
            self.serve_csv(name)
            return
        if parsed.path == "/api/fx":
            qs = parse_qs(parsed.query)
            base = (qs.get("base") or ["CNY"])[0].upper()
            if not FX_BASE_OK.match(base):
                self.send_error(400, "invalid base currency")
                return
            self.serve_fx(base)
            return
        return super().do_GET()

    def send_cors_json(self, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def list_csv_files(self) -> dict:
        files: list[tuple[str, str | None]] = []
        if not DATA_DIR.is_dir():
            return {"ok": False, "error": "data dir missing", "files": [], "recommended": None}

        for p in sorted(DATA_DIR.iterdir()):
            if not p.is_file() or p.suffix.lower() != ".csv":
                continue
            name = p.name
            m = DATE_IN_NAME.search(name)
            date_key = m.group(1) if m else None
            # 优先「随手记账本」前缀，也允许其它 *.csv
            if PREFIX_PATTERN.match(name) or name.lower().endswith(".csv"):
                files.append((name, date_key))

        def sort_key(item: tuple[str, str | None]):
            name, dk = item
            return (dk or "00000000", name)

        files.sort(key=sort_key, reverse=True)
        names = [f[0] for f in files]
        recommended = names[0] if names else None
        return {
            "ok": True,
            "dataDir": str(DATA_DIR),
            "files": names,
            "recommended": recommended,
        }

    def serve_csv(self, name: str):
        if not name or "/" in name or "\\" in name or name.startswith("."):
            self.send_error(400, "invalid name")
            return
        path = (DATA_DIR / name).resolve()
        try:
            path.relative_to(DATA_DIR.resolve())
        except ValueError:
            self.send_error(403, "forbidden")
            return
        if not path.is_file():
            self.send_error(404, "not found")
            return
        try:
            data = path.read_bytes()
        except OSError as e:
            self.send_error(500, str(e))
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(data)

    def serve_fx(self, base: str):
        """代理 Frankfurter 最新汇率，避免浏览器跨域并统一入口。"""
        url = f"https://api.frankfurter.app/latest?{urlencode({'from': base})}"
        try:
            req = Request(url, headers={"User-Agent": "suishouji-dashboard/1.0"})
            with urlopen(req, timeout=15) as resp:
                raw = resp.read().decode("utf-8")
                data = json.loads(raw)
        except HTTPError as e:
            self.send_cors_json({"ok": False, "error": f"fx http {e.code}", "base": base})
            return
        except (URLError, json.JSONDecodeError, OSError) as e:
            self.send_cors_json({"ok": False, "error": str(e), "base": base})
            return

        out = {
            "ok": True,
            "base": data.get("base", base),
            "date": data.get("date"),
            "rates": data.get("rates") or {},
            "provider": "frankfurter.app",
        }
        self.send_cors_json(out)


def main():
    os.chdir(ROOT)
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"看板: http://127.0.0.1:{PORT}/")
    print(f"数据目录: {DATA_DIR}")
    print("按 Ctrl+C 停止")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")


if __name__ == "__main__":
    main()
