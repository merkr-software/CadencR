// B2 (TESTS.md §3): the parts of the first main-thread request of a B1
// repetition, as ADEMark's b2-request-anatomy.ts cuts it: system prompt,
// built-in tools, MCP tools, text injected around the prompt, other params.
// Each part is counted with count_tokens when the API answers, else chars / 4.
const CONVERSATION_KEYS = new Set(["messages", "input", "system", "instructions", "tools"]);
const COUNT_URL = "https://api.anthropic.com/v1/messages/count_tokens";

function blockTexts(content) {
  if (typeof content === "string") return content ? [content] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) => {
    if (typeof part === "string") return part ? [part] : [];
    const kind = part?.type;
    if (kind && !["text", "input_text", "output_text"].includes(kind)) return [];
    return typeof part?.text === "string" && part.text ? [part.text] : [];
  });
}

function systemText(body) {
  if (typeof body.system === "string") return body.system;
  if (Array.isArray(body.system)) return blockTexts(body.system).join("\n\n");
  return typeof body.instructions === "string" ? body.instructions : "";
}

function firstUserTexts(body) {
  const first = (Array.isArray(body.messages) ? body.messages : []).find(
    (message) => message?.role === "user",
  );
  return first ? blockTexts(first.content) : [];
}

/** What the app put around the prompt in the first user message. */
export function injectedText(texts, prompt) {
  const wanted = prompt.trim();
  const parts = [];
  for (const raw of texts) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === wanted) continue;
    if (wanted && trimmed.endsWith(wanted)) {
      const rest = trimmed.slice(0, trimmed.length - wanted.length).trim();
      if (rest) parts.push(rest);
      continue;
    }
    parts.push(raw);
  }
  return parts.join("\n\n");
}

export function anatomyOf(body, prompt) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const isMcp = (tool) => typeof tool?.name === "string" && tool.name.startsWith("mcp__");
  const mcp = tools.filter(isMcp);
  const builtin = tools.filter((tool) => !isMcp(tool));
  const params = Object.fromEntries(
    Object.entries(body).filter(([key]) => !CONVERSATION_KEYS.has(key)),
  );
  return {
    segments: [
      { name: "system", text: systemText(body) },
      { name: "tools", text: builtin.length ? JSON.stringify(builtin) : "" },
      { name: "mcp-tools", text: mcp.length ? JSON.stringify(mcp) : "" },
      { name: "injected", text: injectedText(firstUserTexts(body), prompt) },
      { name: "params", text: Object.keys(params).length ? JSON.stringify(params) : "" },
    ],
    mcpToolNames: mcp.map((tool) => tool.name),
    paramsKeys: Object.keys(params),
  };
}

export const estimateTokens = (text) => (text.length === 0 ? 0 : Math.ceil(text.length / 4));

/** count_tokens with the signed-in account's token; `null` when the API refuses. */
async function countTokens(text, model, token) {
  const answer = await fetch(COUNT_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "oauth-2025-04-20",
    },
    body: JSON.stringify({ model, messages: [{ role: "user", content: text }] }),
  });
  if (!answer.ok) return { tokens: null, error: `HTTP ${answer.status}` };
  const parsed = await answer.json();
  return typeof parsed.input_tokens === "number"
    ? { tokens: parsed.input_tokens, error: null }
    : { tokens: null, error: "no input_tokens" };
}

/** `{ system, tools, mcp-tools, injected, params, total, method, notes }` in tokens. */
export async function measureAnatomy({ body, prompt, model, token }) {
  const anatomy = anatomyOf(body, prompt);
  const result = { method: "count_tokens", notes: [] };
  let total = 0;
  for (const segment of anatomy.segments) {
    let tokens = 0;
    if (segment.text) {
      const counted = token
        ? await countTokens(segment.text, model, token).catch((error) => ({
            tokens: null,
            error: error.message,
          }))
        : { tokens: null, error: "no token" };
      if (counted.tokens === null) {
        result.method = "estimate";
        result.notes.push(`${segment.name}: count_tokens failed (${counted.error}), chars / 4`);
        tokens = estimateTokens(segment.text);
      } else tokens = counted.tokens;
    }
    result[segment.name] = tokens;
    total += tokens;
  }
  return {
    ...result,
    total,
    mcp_tool_names: anatomy.mcpToolNames,
    params_keys: anatomy.paramsKeys,
  };
}
