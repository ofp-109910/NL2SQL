"""模拟供应商，实际验证 HTTP → 默认工作进程 → SDK → 修复版 → DuckDB。"""
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

from nl2sql_handbook.delivery_demo.config import DEFAULT_VERSION, load
from nl2sql_handbook.delivery_demo.server import Service
from nl2sql_handbook.nl2sql_demo import initialize_demo_database


class HTTPDistributionTests(unittest.TestCase):
    def test_default_service_reaches_repaired_worker_and_real_sdk(self):
        replies = [json.dumps({"tables": {"main.orders": ["order_id", "status"]},
                               "relationship_ids": [], "requirements": "统计已完成订单数"}),
                   "SELECT COUNT(*) AS n FROM orders WHERE status='已完成'",
                   json.dumps({"status": "approved", "feedback": "状态与计数符合要求"})]
        received = []

        class Provider(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                received.append((self.path, self.headers.get("Authorization"), data))
                if len(received) > len(replies):
                    self.send_error(500)
                    return
                body = json.dumps({"id": "offline-http-request", "object": "chat.completion", "created": 0,
                                   "model": data["model"], "choices": [{"index": 0, "finish_reason": "stop",
                                   "message": {"role": "assistant", "content": replies[len(received)-1]}}],
                                   "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        provider_thread = Thread(target=provider.serve_forever, daemon=True)
        provider_thread.start()
        try:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                initialize_demo_database(root/"demo.duckdb")
                (root/"knowledge.json").write_text(json.dumps([{"id": "completed-orders",
                    "kind": "business_rule", "tables": ["main.orders"],
                    "text": "已完成订单数只统计 status 为已完成的订单记录。"}]), encoding="utf-8")
                config_file = root/"service.json"
                config_file.write_text(json.dumps({"port": 0, "model": "offline-http-model",
                    "log_file": "events.jsonl", "databases": {"sales": {
                    "database": "demo.duckdb", "knowledge": "knowledge.json"}}}), encoding="utf-8")
                env = {k: v for k, v in os.environ.items()
                       if not k.startswith(("NL2SQL_", "DEEPSEEK_", "LANGSMITH_", "LANGCHAIN_"))}
                env.update(NL2SQL_HOME=directory, NL2SQL_ENV_FILE="missing.env",
                           DEEPSEEK_API_KEY="offline-http-credential",
                           DEEPSEEK_BASE_URL=f"http://127.0.0.1:{provider.server_port}/v1",
                           NO_PROXY="127.0.0.1,localhost", no_proxy="127.0.0.1,localhost")
                with patch.dict(os.environ, env, clear=True):
                    server = Service(load(config_file))  # 不替换 executor，真正启动默认工作进程。
                    thread = Thread(target=server.serve_forever, daemon=True)
                    thread.start()
                    connection = http.client.HTTPConnection(*server.server_address, timeout=30)
                    try:
                        body = json.dumps({"question": "共有多少笔已完成订单？", "database": "sales"}).encode()
                        connection.request("POST", "/query", body, {"Content-Type": "application/json"})
                        response = connection.getresponse()
                        value = json.loads(response.read())
                        self.assertEqual(response.status, 200, value)
                    finally:
                        connection.close()
                        server.shutdown()
                        server.server_close()
                        thread.join()
                self.assertEqual(value["version"], "rag_workflow_v2")
                self.assertEqual(value["rows"], [[8]])
                self.assertEqual(value["metrics"]["model_calls"], 3)
                self.assertNotIn("offline-http-credential", json.dumps(value))
                self.assertNotIn("offline-http-credential", (root/"events.jsonl").read_text())
        finally:
            provider.shutdown()
            provider.server_close()
            provider_thread.join()
        self.assertEqual(len(received), 3)
        self.assertTrue(all(path == "/v1/chat/completions" for path, _, _ in received))
        self.assertTrue(all(auth == "Bearer offline-http-credential" for _, auth, _ in received))
        self.assertTrue(all(body["model"] == "offline-http-model" for _, _, body in received))

    def test_public_service_templates_use_repaired_default(self):
        root = Path(__file__).resolve().parents[1]
        for name in ("service.example.json", "service.docker.json"):
            with self.subTest(config=name):
                value = json.loads((root/"configs"/name).read_text())
                self.assertEqual(value["version"], DEFAULT_VERSION)
                self.assertNotIn("api_key", value)
