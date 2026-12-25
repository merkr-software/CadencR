#!/usr/bin/env python3
"""Codex app-server fixture for goals, as Codex 0.180 behaves. No model or user files.

The thread's goal is kept in `goal.json` in the working directory, so another
process finds it. A turn runs until it is interrupted. An idle, loaded thread
starts a turn when its goal is set active, or still is after an interrupt.
Every request is appended to `requests.log`. Files in the working directory
change what happens:

- `no-goals`: a Codex that does not know the methods.
- `three-turns`: the goal is reached at the end of its third turn, and each turn
  says one thing.
- `one-turn`: the turn ends and none follows; with `dies` too, Codex exits then.
- `refuses-active`: a goal cannot be set active.
- `slow-active`: a goal is set active, and the request answered, only after the
  next interrupt.
- `slow-set`: setting an objective is answered after the next interrupt.

An objective of `too long` is refused.
"""
import json
import pathlib
import sys

if "--version" in sys.argv:
    print("codex-cli 0.180.0")
    sys.exit(0)

log = pathlib.Path("requests.log")
stored = pathlib.Path("goal.json")
root = "root-thread"
loaded = False
running = None
generation = 0
late, held = None, False


def emit(value):
    print(json.dumps(value), flush=True)


def notify(method, **params):
    emit({"method": method, "params": params})


def asked(name):
    return pathlib.Path(name).exists()


def read_goal():
    return json.loads(stored.read_text()) if stored.exists() else None


def start_turn():
    global running, generation
    generation += 1
    running = f"turn-{generation}"
    notify("thread/status/changed", threadId=root,
           status={"type": "active", "activeFlags": []})
    notify("turn/started", threadId=root,
           turn={"id": running, "status": "inProgress", "items": []})


def complete_turn():
    notify("turn/completed", threadId=root,
           turn={"id": running, "status": "completed", "items": []})


def say(text):
    item = {"type": "agentMessage", "id": f"message-{generation}", "text": ""}
    notify("item/started", threadId=root, turnId=running, item=item)
    notify("item/agentMessage/delta", threadId=root, turnId=running,
           itemId=item["id"], delta=text)
    notify("item/completed", threadId=root, turnId=running, item=dict(item, text=text))


def reach_goal_in_three_turns():
    global running
    for _ in range(2):
        say(f"Step {generation}.")
        complete_turn()
        start_turn()
    say(f"Step {generation}.")
    set_goal({"status": "complete"})
    complete_turn()
    running = None


def set_goal(params):
    goal = read_goal()
    if params.get("objective") == "too long":
        return {"code": -32600, "message": "the objective is too long"}
    if params.get("status") == "active" and asked("refuses-active"):
        return {"code": -32600, "message": "goals are disabled"}
    if goal is None and "objective" not in params:
        return {"code": -32600, "message": f"cannot update goal for thread {root}: no goal exists"}
    goal = goal or {"threadId": root, "status": "active", "tokenBudget": None,
                    "tokensUsed": 0, "timeUsedSeconds": 0, "createdAt": 1, "updatedAt": 1}
    goal.update({key: params[key] for key in ("objective", "status") if key in params})
    stored.write_text(json.dumps(goal))
    if loaded:
        notify("thread/goal/updated", threadId=root, turnId=None, goal=goal)
    return {"goal": goal}


def handle(method, params):
    global running, loaded
    if method == "initialize":
        return {"userAgent": "codex-cli/0.180.0"}
    if method == "config/read":
        return {"config": {"model": "qa-model", "model_reasoning_effort": "low",
                           "service_tier": None}}
    if method == "model/list":
        return {"data": [{"id": "qa-model", "model": "qa-model", "displayName": "QA model",
                          "isDefault": True, "supportedReasoningEfforts": [],
                          "defaultReasoningEffort": "low"}], "nextCursor": None}
    if method in ("skills/list", "mcpServerStatus/list", "thread/backgroundTerminals/list"):
        return {"data": [], "nextCursor": None}
    if method in ("thread/start", "thread/resume"):
        loaded = True
        return {"thread": {"id": root, "turns": []}}
    if method == "turn/interrupt":
        if running is None or params.get("turnId") != running:
            return {"code": -32600, "message": "no active turn to interrupt"}
        notify("turn/completed", threadId=root,
               turn={"id": running, "status": "interrupted", "items": []})
        running = None
        if (read_goal() or {}).get("status") == "active":
            start_turn()
        return {}
    if method.startswith("thread/goal/") and asked("no-goals"):
        return {"code": -32600, "message": f"Invalid request: unknown variant `{method}`, "
                                           "expected one of `initialize`"}
    if method == "thread/goal/get":
        return {"goal": read_goal()}
    if method == "thread/goal/set":
        return set_goal(params)
    if method == "thread/goal/clear":
        cleared = stored.exists()
        stored.unlink(missing_ok=True)
        if cleared and loaded:
            notify("thread/goal/cleared", threadId=root)
        return {"cleared": cleared}
    return {}


def held_back(params):
    """Whether this goal change, the first of its kind, waits for an interrupt."""
    return ("objective" in params and asked("slow-set")
            or params.get("status") == "active" and asked("slow-active"))


def respond(msg):
    global running
    method, params = msg["method"], msg.get("params") or {}
    result = handle(method, params)
    emit({"id": msg["id"], "error" if "code" in result else "result": result})
    if method != "thread/goal/set" or result.get("goal", {}).get("status") != "active":
        return
    if loaded and running is None:
        start_turn()
    elif running and asked("three-turns"):
        reach_goal_in_three_turns()
    elif running and asked("one-turn"):
        complete_turn()
        running = None
        if asked("dies"):
            sys.exit(1)


for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method, params = msg["method"], msg.get("params") or {}
    with log.open("a") as out:
        out.write(json.dumps({"method": method, "params": params}) + "\n")
    if method == "turn/start":
        emit({"id": msg["id"], "result": {"turn": {"id": f"turn-{generation + 1}"}}})
        start_turn()
    elif method == "thread/goal/set" and not held and held_back(params):
        late, held = msg, True
    else:
        respond(msg)
        if method == "turn/interrupt" and late:
            respond(late)
            late = None
