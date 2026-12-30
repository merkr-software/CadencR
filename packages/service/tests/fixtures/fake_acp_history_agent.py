#!/usr/bin/env python3
"""ACP agent whose saved conversations can only be listed and loaded.

Usage: <command> --workspace DIR [--log FILE] [--pids FILE] [behaviour flags]
With --conversations-command, it also implements the `conversations` command.
"""

import json
import os
import subprocess
import sys

MODELS = [{
    "id": "model", "name": "Model", "category": "model", "type": "select",
    "currentValue": "fixture/default",
    "options": [{"value": "fixture/default", "name": "Default"}],
}]


def flag(name):
    return name in sys.argv


def option(name):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else None


def send(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


def update(session_id, body):
    send({"method": "session/update",
          "params": {"sessionId": session_id, "update": body}})


def die(reason):
    print(reason, file=sys.stderr, flush=True)
    os._exit(3)


def text(kind, value):
    return {"sessionUpdate": kind, "content": {"type": "text", "text": value}}


def replay(session_id):
    update("another-session", text("agent_message_chunk", "not this one"))
    for body in [
        text("user_message_chunk", "Fix the "),
        text("user_message_chunk", "bug"),
        text("agent_thought_chunk", "Reading first."),
        {"sessionUpdate": "tool_call", "toolCallId": "call-1", "title": "Read a.txt",
         "kind": "read", "status": "pending", "rawInput": {"path": "a.txt"}},
        {"sessionUpdate": "tool_call_update", "toolCallId": "call-1", "status": "completed",
         "content": [{"type": "content", "content": {"type": "text", "text": "hello"}}]},
        {"sessionUpdate": "current_mode_update", "currentModeId": "ask"},
        text("agent_message_chunk", "Done."),
    ]:
        update(session_id, body)


def sessions():
    workspace = option("--workspace")
    ids = ["session-1", "session-2", "session-3"]
    rows = [{"sessionId": it, "cwd": workspace, "title": f"Title of\n{it}",
             "updatedAt": "2026-12-01T10:00:00Z"} for it in ids]
    rows[2]["updatedAt"] = "yesterday"
    # An agent may ignore the `cwd` filter.
    return rows + [{"sessionId": "elsewhere", "cwd": "/somewhere/else"}]


def list_page(cursor):
    rows = sessions()
    start = int(cursor or 0)
    page = {"sessions": rows[start:start + 2]}
    if flag("--endless-pages"):
        page["nextCursor"] = "0"
    elif start + 2 < len(rows):
        page["nextCursor"] = str(start + 2)
    return page


def initialize():
    capabilities = {"close": {}}
    if not flag("--no-list"):
        capabilities["list"] = {}
    return {"protocolVersion": 1,
            "agentInfo": {"name": "history-fixture", "version": "1.0.0"},
            "agentCapabilities": {"loadSession": True, "sessionCapabilities": capabilities}}


def load(request_id, params):
    if flag("--exit-on-load"):
        die("history is locked")
    if flag("--missing-on-load"):
        send({"id": request_id, "error": {"code": -32002, "message": "Resource not found"}})
        return
    send({"id": 900, "method": "session/request_permission",
          "params": {"sessionId": params["sessionId"], "toolCall": {"toolCallId": "call-1"},
                     "options": []}})
    replay(params["sessionId"])
    send({"id": request_id, "result": {}})


def run():
    child = subprocess.Popen(["sleep", "120"], stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if option("--pids"):
        with open(option("--pids"), "a", encoding="utf-8") as pids:
            pids.write(f"{os.getpid()}\n{child.pid}\n")
    for line in sys.stdin:
        request = json.loads(line)
        method, request_id = request.get("method"), request.get("id")
        if option("--log"):
            with open(option("--log"), "a", encoding="utf-8") as log:
                log.write((method or f"answer {request['error']['code']}") + "\n")
        params = request.get("params") or {}
        if method == "initialize":
            if flag("--exit-on-start"):
                die("no config found")
            send({"id": request_id, "result": initialize()})
        elif method == "session/list":
            result = {"items": []} if flag("--malformed-list") else list_page(params.get("cursor"))
            send({"id": request_id, "result": result})
        elif method == "session/load":
            load(request_id, params)
        elif method == "session/close":
            send({"id": request_id, "result": {}})
        elif method and request_id is not None:
            send({"id": request_id, "error": {"code": -32601, "message": "method not found"}})


def conversations():
    workspace = option("--workspace")
    if sys.argv[2] == "list":
        listed = workspace in sys.argv[3:sys.argv.index("--workspace")]
        print(json.dumps([{
            "session_id": "command-1", "cwd": workspace, "title": "From the command",
            "model": "fixture/default", "branch": "main",
            "started_at": "2026-12-01T09:00:00Z", "updated_at": "2026-12-01T09:01:00Z",
        }] if listed else []))
        return
    if option("--session") != "command-1":
        print(json.dumps({"not_found": True}))
        return
    for message in [
        {"role": "user", "kind": "text", "content": "Fix the bug",
         "created_at": "2026-12-01T09:00:00Z"},
        {"role": "assistant", "kind": "tool_use", "content": '{"path":"a.txt"}',
         "tool_name": "Read", "tool_use_id": "t1", "created_at": "2026-12-01T09:00:30Z"},
        {"role": "user", "kind": "tool_result", "content": "hello", "tool_use_id": "t1",
         "created_at": "2026-12-01T09:00:31Z"},
        {"role": "assistant", "kind": "text", "content": "Done.",
         "created_at": "2026-12-01T09:01:00Z"},
    ]:
        print(json.dumps(message))


def main():
    command = sys.argv[1] if len(sys.argv) > 1 else None
    if command == "models":
        print(json.dumps(MODELS))
    elif command == "run":
        run()
    elif command == "host-integration" and flag("--conversations-command"):
        print(json.dumps({"conversationHistory": True}))
    elif command == "conversations" and flag("--conversations-command"):
        conversations()
    else:
        print(f"unknown or invalid provider command `{command}`", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
