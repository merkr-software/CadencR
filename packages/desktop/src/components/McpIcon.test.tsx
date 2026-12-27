import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServerIcons } from "@/api/generated";
import { CompactToolLine } from "@/components/agent-session/CompactToolLine";
import { McpToolBlock } from "@/components/McpToolBlock";
import { McpServerScope } from "@/lib/mcp-server-scope";
import { MachineScope } from "@/lib/mesh/machine-scope";
import { parseMcpTool } from "@/lib/mcp-tool-parser";
import type { AgentBlockData } from "@/types/agent-block";

const customInstance = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", async (original) => ({
  ...(await original<typeof import("@/api/client")>()),
  customInstance,
}));
const machineGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mesh/machine-registry", async (original) => ({
  ...(await original<typeof import("@/lib/mesh/machine-registry")>()),
  requireMachineClient: (nodeId: string) => ({
    get: (url: string, request: unknown) => machineGet(nodeId, url, request),
  }),
}));

const ICONS: McpServerIcons = {
  settled: true,
  icons: [{ src: "https://static.linear.app/icon.svg", theme: null }],
};
const PARAMS = { provider_id: "one", project_id: 7, server_name: "claude_ai_Linear" };
const IMAGE = new Blob(["<svg/>"], { type: "image/svg+xml" });

function serve(image: () => Promise<Blob>): void {
  customInstance.mockImplementation(({ url }: { url: string }) =>
    url === "/api/agent-extensions/mcp/icons" ? Promise.resolve(ICONS) : image(),
  );
}

function renderIn(scope: { providerId?: string; machine?: string }, ui: ReactElement) {
  const conversation = (
    <McpServerScope providerId={scope.providerId} projectId={7}>
      {ui}
    </McpServerScope>
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {scope.machine ? (
        <MachineScope nodeId={scope.machine} featureId={1}>
          {conversation}
        </MachineScope>
      ) : (
        conversation
      )}
    </QueryClientProvider>,
  );
}

const call: AgentBlockData = {
  id: "call",
  type: "tool_call",
  content: "",
  toolName: "mcp__claude_ai_Linear__list_issues",
  toolArgs: "{}",
};

const requested = () => customInstance.mock.calls.map(([config]) => config as { url: string });

describe("the icon of an MCP call", () => {
  beforeEach(() => {
    customInstance.mockReset();
    serve(() => Promise.resolve(IMAGE));
  });

  it("replaces the tool glyph, through the service", async () => {
    const { container } = renderIn({ providerId: "one" }, <CompactToolLine block={call} />);
    expect(container.querySelector("svg")).not.toBeNull();
    await waitFor(() =>
      expect(container.querySelector("img")?.src).toMatch(/^data:image\/svg\+xml/),
    );
    expect(container.querySelector("svg")).toBeNull();
    expect(requested()[0]).toMatchObject({ params: PARAMS });
    expect(requested()[1]).toMatchObject({
      url: "/api/agent-extensions/mcp/icon",
      params: { url: "https://static.linear.app/icon.svg" },
    });
  });

  it("stands beside the server's name in the full block", async () => {
    const mcp = parseMcpTool(call.toolName ?? "", "{}");
    if (!mcp) throw new Error("not an MCP call");
    const { container } = renderIn({ providerId: "one" }, <McpToolBlock mcp={mcp} />);
    await waitFor(() => expect(container.querySelector("img")).not.toBeNull());
    expect(screen.getByText("claude_ai_Linear")).toBeInTheDocument();
  });

  it("keeps the glyph when the image cannot load", async () => {
    serve(() => Promise.reject(new Error("offline")));
    const { container } = renderIn({ providerId: "one" }, <CompactToolLine block={call} />);
    await waitFor(() => expect(customInstance).toHaveBeenCalledTimes(2));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("keeps the red glyph on a failed call", () => {
    const result: AgentBlockData = {
      id: "result",
      type: "tool_result",
      content: "denied",
      isError: true,
    };
    const { container } = renderIn(
      { providerId: "one" },
      <CompactToolLine block={call} result={result} />,
    );
    expect(customInstance).not.toHaveBeenCalled();
    expect(container.querySelector("svg")).toHaveClass("text-(--acc-red)");
  });

  it("asks again while the service lists the servers", async () => {
    let asked = 0;
    customInstance.mockImplementation(({ url }: { url: string }) => {
      if (url !== "/api/agent-extensions/mcp/icons") return Promise.resolve(IMAGE);
      asked += 1;
      return Promise.resolve(asked === 1 ? { settled: false, icons: [] } : ICONS);
    });
    const { container } = renderIn({ providerId: "one" }, <CompactToolLine block={call} />);
    await waitFor(() => expect(container.querySelector("img")).not.toBeNull(), { timeout: 4000 });
    expect(asked).toBe(2);
  });

  it("asks the machine the conversation runs on, and loads the image from here", async () => {
    machineGet.mockResolvedValue(ICONS);
    const { container } = renderIn(
      { providerId: "one", machine: "node-b" },
      <CompactToolLine block={call} />,
    );
    await waitFor(() => expect(container.querySelector("img")).not.toBeNull());
    expect(machineGet).toHaveBeenCalledExactlyOnceWith(
      "node-b",
      "/api/agent-extensions/mcp/icons",
      expect.objectContaining({ params: PARAMS }),
    );
    expect(requested().map(({ url }) => url)).toEqual(["/api/agent-extensions/mcp/icon"]);
  });

  it("asks for nothing outside a session or for Cadencr's own servers", () => {
    renderIn({}, <CompactToolLine block={call} />);
    renderIn(
      { providerId: "one" },
      <CompactToolLine
        block={{ ...call, toolName: "mcp__cadencr-project__project_list_sessions" }}
      />,
    );
    renderIn({ providerId: "one" }, <CompactToolLine block={{ ...call, toolName: "Read" }} />);
    expect(customInstance).not.toHaveBeenCalled();
  });
});
