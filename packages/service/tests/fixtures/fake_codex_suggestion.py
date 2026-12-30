#!/usr/bin/env python3
"""Codex app-server fixture for suggested next messages, as Codex 0.180
behaves. No model or user files.

A turn ends right after it starts, unless its prompt is `work`. The one of
`delegate` leaves a sub-agent at work behind it. Every request is appended
to `requests.log`. Files in the working directory change what happens:

- `old`: a Codex that does not know `thread/sample`.
- `slow`: a sample is answered only once canceled.
- `provider`: the name of the model provider the config selects.
"""
import json
import pathlib
import sys
import time

if "--version" in sys.argv:
    print("codex-cli 0.180.0")
    sys.exit(0)

log = pathlib.Path("requests.log")
root = "root-thread"
turns = 0
sampling = None


def emit(value):
    print(json.dumps(value), flush=True)


def asked(name):
    return pathlib.Path(name).exists()


def turn(method, status):
    emit({"method": method, "params": {
        "threadId": root, "turn": {"id": f"turn-{turns}", "status": status, "items": []}}})


def refused(method):
    return {"code": -32600, "message": f"Invalid request: unknown variant `{method}`, "
                                       "expected one of `initialize`"}


def handle(method, params):
    if method == "initialize":
        return {"userAgent": "codex-cli/0.180.0"}
    if method == "config/read":
        provider = pathlib.Path("provider")
        return {"config": {"model": "qa-model", "model_reasoning_effort": "low",
                           "service_tier": None, "model_provider":
                           provider.read_text() if provider.exists() else None}}
    if method == "model/list":
        return {"data": [{"id": "qa-model", "model": "qa-model", "displayName": "QA model",
                          "isDefault": True, "supportedReasoningEfforts": [],
                          "defaultReasoningEffort": "low"}], "nextCursor": None}
    if method in ("skills/list", "mcpServerStatus/list", "thread/backgroundTerminals/list"):
        return {"data": [], "nextCursor": None}
    if method in ("thread/start", "thread/resume"):
        return {"thread": {"id": root, "turns": []}}
    if method == "thread/sample":
        if asked("old"):
            return refused(method)
        if params["expectedTurnId"] != f"turn-{turns}":
            return {"code": -32600, "message": "the thread moved on"}
        return {"text": json.dumps({"suggestion": f"next after {turns}"}),
                "sourceTurnId": f"turn-{turns}"}
    return {}


for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method, params = msg["method"], msg.get("params") or {}
    with log.open("a") as out:
        out.write(json.dumps({"id": msg["id"], "method": method, "params": params}) + "\n")
    if method == "thread/sample" and asked("slow"):
        sampling = msg["id"]
        continue
    if method == "thread/sample/cancel" and params["requestId"] == sampling:
        emit({"id": sampling, "error": {"code": -32603, "message": "sample canceled"}})
        sampling = None
    if method == "turn/start":
        turns += 1
        emit({"id": msg["id"], "result": {"turn": {"id": f"turn-{turns}"}}})
        turn("turn/started", "inProgress")
        if params["input"][0]["text"] == "delegate":
            emit({"method": "item/completed", "params": {
                "threadId": root, "turnId": f"turn-{turns}", "item": {
                    "type": "subAgentActivity", "id": "spawn", "kind": "started",
                    "agentThreadId": "child", "agentPath": "/root/child"}}})
            emit({"method": "turn/started", "params": {
                "threadId": "child", "turn": {"id": "child-1", "status": "inProgress",
                                              "items": []}}})
        # The client reads the answer to `turn/start` first, as with a real one.
        time.sleep(0.05)
        if params["input"][0]["text"] != "work":
            turn("turn/completed", "completed")
        continue
    result = handle(method, params)
    emit({"id": msg["id"], "error" if "code" in result else "result": result})
    if method == "turn/interrupt":
        turn("turn/completed", "interrupted")
