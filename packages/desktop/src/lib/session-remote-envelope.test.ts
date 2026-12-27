import { describe, expect, it } from "vitest";
import type { AgentMessageOrigin } from "@/api/generated";
import { parseRemoteSessionGate, parseRemoteSessionReply } from "./session-remote-envelope";

const relayed = (note: string): AgentMessageOrigin => ({ originKind: "system_generated", note });
const FROM =
  'from-node="node-b" from-machine="Studio" from-session-uuid="s-1" from-conversation-uuid="c-1" from-feature-title="Fix &amp; ship"';

describe("parseRemoteSessionGate", () => {
  it("parses a gate relayed from another machine", () => {
    const gate = parseRemoteSessionGate(
      `<cadencr-gate ${FROM} kind="permission" request-id="req-1">\n{"tool_name":"Bash","tool_input":{"command":"ls"}}\n</cadencr-gate>`,
      relayed("mesh_follow_gate"),
    );
    expect(gate).toMatchObject({
      nodeId: "node-b",
      machineName: "Studio",
      sessionUuid: "s-1",
      conversationUuid: "c-1",
      title: "Fix & ship",
      kind: "permission",
      requestId: "req-1",
    });
  });

  it("ignores a gate this machine did not relay", () => {
    const content = `<cadencr-gate ${FROM} kind="question" request-id="r">{}</cadencr-gate>`;
    expect(parseRemoteSessionGate(content, relayed("something_else"))).toBeNull();
    expect(parseRemoteSessionGate(content, { originKind: "user" })).toBeNull();
    expect(parseRemoteSessionGate(content, null)).toBeNull();
  });

  it("refuses an envelope without its origin or a JSON body", () => {
    expect(
      parseRemoteSessionGate(
        '<cadencr-gate from-node="node-b" kind="question" request-id="r">{}</cadencr-gate>',
        relayed("mesh_follow_gate"),
      ),
    ).toBeNull();
    expect(
      parseRemoteSessionGate(
        `<cadencr-gate ${FROM} kind="question" request-id="r">not json</cadencr-gate>`,
        relayed("mesh_follow_gate"),
      ),
    ).toBeNull();
  });

  it("falls back to the node id when the machine name is missing", () => {
    const gate = parseRemoteSessionGate(
      '<cadencr-gate from-node="node-b" from-session-uuid="s" from-conversation-uuid="c" kind="plan" request-id="p">{}</cadencr-gate>',
      relayed("mesh_follow_gate"),
    );
    expect(gate?.machineName).toBe("node-b");
  });
});

describe("parseRemoteSessionReply", () => {
  it("parses a turn end relayed from another machine", () => {
    const reply = parseRemoteSessionReply(
      `<cadencr-reply ${FROM} status="completed" link="followed">All green</cadencr-reply>`,
      relayed("mesh_follow_reply"),
    );
    expect(reply).toMatchObject({ status: "completed", body: "All green", nodeId: "node-b" });
  });

  it("parses a partial update relayed from another machine", () => {
    const reply = parseRemoteSessionReply(
      `<cadencr-reply ${FROM} status="waiting" link="followed">Still waiting. This is a partial update.</cadencr-reply>`,
      relayed("mesh_follow_reply"),
    );
    expect(reply).toMatchObject({ status: "waiting", nodeId: "node-b" });
  });

  it("refuses an unknown status or another note", () => {
    const content = `<cadencr-reply ${FROM} status="maybe">x</cadencr-reply>`;
    expect(parseRemoteSessionReply(content, relayed("mesh_follow_reply"))).toBeNull();
    expect(
      parseRemoteSessionReply(
        `<cadencr-reply ${FROM} status="failed">x</cadencr-reply>`,
        relayed("mesh_follow_gate"),
      ),
    ).toBeNull();
  });
});
