#!/usr/bin/env python3
"""Protocol fixtures installed as codex and claude inside one QA run."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import threading
import uuid

binary = Path(__file__)
if binary.name == "claude":
    if "--version" in sys.argv:
        print("2.1.0 (Claude Code)")
        sys.exit()
    for line in sys.stdin:
        request = json.loads(line)
        if request.get("type") == "control_request":
            print(json.dumps({"type": "control_response", "response": {
                "subtype": "success", "request_id": request["request_id"],
                "response": {"models": [{"value": "opus", "displayName": "Opus",
                                         "description": "Opus"}], "commands": [], "account": {}}
            }}), flush=True)
    sys.exit()

fixture = runpy.run_path(str(binary.with_name("fake_codex_stop.py")))
emit, notify, turn = (fixture[key] for key in ("emit", "notify", "turn"))
thread = str(uuid.uuid4())
worker = None
generation = 0
running = None

# Only named probes may use filesystem checkpoints. Other prompts can be
# background naming requests, even when they quote a probe.
STREAM_PROBES = {
    "first", "network", "parallel", "after",
    "queue-hold", "queue-retry", "queue-repeat", "queue-late",
}
WORKER_PROBES = {"stop", "quit"}


def record(**fields):
    with binary.with_name("events.jsonl").open("a") as out:
        print(json.dumps(dict(pid=os.getpid(), **fields)), file=out)


def delta(item, text):
    notify("item/agentMessage/delta", threadId=thread, turnId=running,
           itemId=item, delta=text)


def finish(status):
    global running
    notify("turn/completed", threadId=thread, turn=turn(running, status))
    running = None
    notify("thread/status/changed", threadId=thread, status={"type": "idle"})


def checkpoint(name):
    try:
        # Several bounded UI operations can happen in another project while held.
        fixture["pause_at"](name, timeout=240)
    except TimeoutError:
        record(event="expired", checkpoint=name)
        raise


def stream(name, item):
    checkpoint(name)
    delta(item, f" middle-{name}")
    checkpoint(name + "-end")
    delta(item, f" end-{name}")
    finish("completed")


def start(params):
    global worker
    prompt = " ".join(i.get("text", "") for i in params.get("input", []))
    record(event="start", prompt=prompt, thread=thread, model=params.get("model"), cwd=os.getcwd())
    notify("turn/started", threadId=thread, turn=turn(running, "inProgress"))
    notify("item/completed", threadId=thread, turnId=running, item={
        "type": "userMessage", "id": "user-" + running,
        "content": [{"type": "inputText", "text": prompt}]})
    item = "note-" + running
    notify("item/started", threadId=thread, turnId=running,
           item={"type": "agentMessage", "id": item, "text": ""})
    name = prompt.removeprefix("probe-")
    if not prompt.startswith("probe-") or name not in STREAM_PROBES | WORKER_PROBES:
        delta(item, "__FEATURE_NAME_START__QA session__FEATURE_NAME_END__")
        finish("completed")
        return
    if name in WORKER_PROBES:
        # A background terminal survives interrupt until explicitly terminated.
        # EOF also releases it if the app-server itself dies.
        worker = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"],
                                  stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
        record(event=name, child=worker.pid)
        notify("item/started", threadId=thread, turnId=running, item={
            "type": "commandExecution", "id": "exec-" + running, "command": "qa-worker",
            "cwd": ".", "processId": str(worker.pid), "status": "inProgress",
            "commandActions": []})
    delta(item, "begin-" + name)
    if name in STREAM_PROBES:
        threading.Thread(target=stream, args=(name, item), daemon=True).start()


for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method, params = msg["method"], msg.get("params", {})
    if method == "turn/start":
        generation += 1
        running = f"{thread}-{generation}"
        emit({"id": msg["id"], "result": {"turn": {"id": running}}})
        start(params)
        continue
    result = {}
    if method in ("thread/start", "thread/resume"):
        thread = params.get("threadId", thread)
        record(event=method, thread=thread, model=params.get("model"))
        result = {"thread": {"id": thread, "turns": []}}
    elif method == "turn/interrupt":
        if error := fixture["interrupt_error"](running, params):
            emit({"id": msg["id"], "error": error})
            continue
        record(event="interrupt", thread=thread)
        finish("interrupted")
    elif method == "thread/backgroundTerminals/terminate":
        if worker and params["processId"] == str(worker.pid):
            worker.stdin.close()
            worker.wait(timeout=5)
            record(event="terminate", child=worker.pid)
            result = {"terminated": True}
    else:
        result = fixture["handle"](method, params)
        if method == "model/list":
            result["data"].append(dict(result["data"][0], id="qa-alt", model="qa-alt",
                                       displayName="Alternate", isDefault=False))
    emit({"id": msg["id"], "result": result})
