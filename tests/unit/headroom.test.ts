import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { compressWithHeadroom } from "../../src/utils/headroom";
import { getProxyConfig, updateProxyConfig } from "../../src/config/manager";

describe("Headroom Inline Context Compression", () => {
  beforeEach(async () => {
    await updateProxyConfig({
      features: {
        ...getProxyConfig().features,
        headroomCompression: true
      }
    });
  });

  test("compressWithHeadroom normalizes tool call IDs properly", async () => {
    const messages = [
      {
        role: "assistant",
        content: "Running tool...",
        tool_calls: [
          {
            id: "sig:abc:call_tool_1.0:test",
            type: "function",
            function: {
              name: "read_database",
              arguments: '{"query": "SELECT * FROM users"}'
            }
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "sig:abc:call_tool_1.0:test",
        content: JSON.stringify({ status: "success", rows: [{ id: 1, name: "Alice" }] })
      }
    ];

    const result = await compressWithHeadroom(messages, "gpt-4o", true);

    expect(result).toBeDefined();
    expect(result.messages).toHaveLength(2);
    // Verified tool call ID preserves sig prefix and normalizes inner id
    expect(result.messages[0].tool_calls[0].id).toBe("sig:abc:call_tool_1_0_test");
    expect(result.messages[1].tool_call_id).toBe("sig:abc:call_tool_1_0_test");
    expect(result.messages[0].tool_calls[0].id).toBe(result.messages[1].tool_call_id);
    expect(typeof result.tokens_saved).toBe("number");
    expect(typeof result.compression_ratio).toBe("number");
  });

  test("compressWithHeadroom gracefully skips compression when feature is disabled", async () => {
    await updateProxyConfig({
      features: {
        ...getProxyConfig().features,
        headroomCompression: false
      }
    });

    const messages = [
      { role: "user", content: "Hello world" }
    ];

    const result = await compressWithHeadroom(messages, "gpt-4o");
    expect(result.compressed).toBe(false);
    expect(result.tokens_saved).toBe(0);
    expect(result.compression_ratio).toBe(1);
    expect(result.messages[0].content).toBe("Hello world");
  });

  test("compressWithHeadroom handles long tool output without throwing", async () => {
    const largeToolOutput = JSON.stringify({
      logs: Array.from({ length: 150 }, (_, i) => ({
        timestamp: new Date().toISOString(),
        level: "INFO",
        message: `Service worker worker-${i} processed telemetry event #${1000 + i}`,
        metadata: {
          traceId: `trace-${Math.random().toString(36).substring(2, 10)}`,
          durationMs: 42.5
        }
      }))
    });

    const messages = [
      { role: "user", content: "Analyze the latest logs" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_logs_001",
            type: "function",
            function: { name: "get_logs", arguments: "{}" }
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: "call_logs_001",
        content: largeToolOutput
      }
    ];

    const result = await compressWithHeadroom(messages, "gemini-2.5-flash");

    expect(result).toBeDefined();
    expect(result.messages).toHaveLength(3);
    expect(result.messages[2].role).toBe("tool");
    expect(result.messages[2].content).toBeDefined();
    expect(typeof result.tokens_saved).toBe("number");
    expect(typeof result.compression_ratio).toBe("number");
  });

  test("transformToGoogleBody correctly extracts thought_signature from sig: tool call IDs", async () => {
    const { transformToGoogleBody } = await import("../../src/utils/transform");
    const testSig = "EtILCs8LARFNMg95DPyF19h7xEiGtfoFF1o9SuqigWowCoYYpDabTl1CXDhxeLCJri5ee";
    const messages = [
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: `sig:${testSig}:call_lookup_123`,
            type: "function",
            function: {
              name: "mcp_context7_query_docs",
              arguments: '{"query": "antigravity"}'
            }
          }
        ]
      },
      {
        role: "tool",
        tool_call_id: `sig:${testSig}:call_lookup_123`,
        name: "mcp_context7_query_docs",
        content: JSON.stringify({ result: "ok" })
      }
    ];

    // Compress first (as server does)
    const compressed = await compressWithHeadroom(messages, "gemini-3.8-flash", true);
    expect(compressed.messages[0].tool_calls[0].id).toContain(testSig);

    // Transform to Google Body
    const googleBody = transformToGoogleBody(
      { model: "gemini-3.8-flash", messages: compressed.messages },
      "test-project",
      false,
      "us-central1"
    );

    expect(googleBody.request.contents).toBeDefined();
    // Assistant message with functionCall
    const assistantContent = googleBody.request.contents.find((c: any) => c.role === "model");
    expect(assistantContent).toBeDefined();
    const functionCallPart = assistantContent.parts.find((p: any) => p.functionCall);
    expect(functionCallPart).toBeDefined();

    // Verify thoughtSignature is on Part (and NOT on functionCall to prevent schema violation)
    expect(functionCallPart.thoughtSignature).toBe(testSig);
    expect(functionCallPart.functionCall.thoughtSignature).toBeUndefined();
    expect(functionCallPart.functionCall.thought_signature).toBeUndefined();
    expect(functionCallPart.functionCall.id).toBe("call_lookup_123");

    // Tool response message with functionResponse
    const userContent = googleBody.request.contents.find(
      (c: any) => c.role === "user" && c.parts.some((p: any) => p.functionResponse)
    );
    expect(userContent).toBeDefined();
    const functionResponsePart = userContent.parts.find((p: any) => p.functionResponse);
    expect(functionResponsePart).toBeDefined();
    expect(functionResponsePart.functionResponse.id).toBe("call_lookup_123");

    // Both IDs match exactly
    expect(functionCallPart.functionCall.id).toBe(functionResponsePart.functionResponse.id);
  });
});
