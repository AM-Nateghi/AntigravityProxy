
import { describe, expect, test } from "bun:test";
import { transformToGoogleBody, transformGoogleEventToOpenAI } from "../../src/utils/transform";

describe("Unit Tests: transformToGoogleBody", () => {
  test("Basic message transformation", () => {
    const openaiBody = {
      model: "gpt-4o",
      messages: [
        { role: "user", content: "Hello Gemini" }
      ],
      temperature: 0.5
    };

    const result = transformToGoogleBody(openaiBody, "test-project", false, "us-central1");

    expect(result.project).toBe("test-project");
    expect(result.model).toBe("gpt-4o"); // It passes through if no antigravity prefix
    expect(result.request.contents).toHaveLength(1);
    expect(result.request.contents[0].role).toBe("user");
    expect(result.request.contents[0].parts[0].text).toBe("Hello Gemini");
    expect(result.request.generationConfig.temperature).toBe(0.5);
  });

  test("Antigravity model prefix removal", () => {
    const openaiBody = {
      model: "antigravity-gemini-2.0-flash",
      messages: [{ role: "user", content: "Hi" }]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    expect(result.model).toBe("gemini-2.0-flash");
  });

  test("Thinking level extraction for CLI", () => {
    const openaiBody = {
      model: "gemini-3-flash-thinking-medium",
      messages: [{ role: "user", content: "Hi" }]
    };

    const result = transformToGoogleBody(openaiBody, "p", true, "us-central1"); // isCli = true
    expect(result.model).toBe("gemini-3-flash-preview");
    expect(result.request.generationConfig.thinkingConfig.thinkingLevel).toBe("medium");
  });

  test("Multi-turn conversation", () => {
    const openaiBody = {
      model: "gemini-1.5-pro",
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there!" },
        { role: "user", content: "How are you?" }
      ]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    expect(result.request.contents).toHaveLength(3);
    expect(result.request.contents[0].role).toBe("user");
    expect(result.request.contents[1].role).toBe("model"); // OpenAI assistant -> Google model
    expect(result.request.contents[2].role).toBe("user");
  });

  test("Tool transformation", () => {
    const openaiBody = {
      model: "gemini-1.5-pro",
      messages: [{ role: "user", content: "Check weather" }],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Get weather",
            parameters: {
              type: "object",
              properties: {
                location: { type: "string" }
              },
              required: ["location"]
            }
          }
        }
      ]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    expect(result.request.tools).toBeDefined();
    expect(result.request.tools[0].functionDeclarations).toHaveLength(1);
    expect(result.request.tools[0].functionDeclarations[0].name).toBe("get_weather");
    expect(result.request.tools[0].functionDeclarations[0].parameters.properties.location).toBeDefined();
  });

  test("Tool transformation with non-string enum values", () => {
    const openaiBody = {
      model: "gemini-3.6-flash-medium",
      messages: [{ role: "user", content: "Test" }],
      tools: [
        {
          type: "function",
          function: {
            name: "test_enum",
            description: "Test enum",
            parameters: {
              type: "object",
              properties: {
                flag: { type: "string", enum: [true, false] }
              }
            }
          }
        }
      ]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    const enumVals = result.request.tools[0].functionDeclarations[0].parameters.properties.flag.enum;
    expect(enumVals).toEqual(["true", "false"]);
  });

  test("Claude Opus 4.6 Thinking mapping and budget", () => {
    const openaiBody = {
      model: "antigravity-claude-opus-4-6-thinking-high",
      messages: [{ role: "user", content: "Hi" }]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    expect(result.model).toBe("claude-opus-4-6-thinking");
    expect(result.request.generationConfig.thinkingConfig.includeThoughts).toBe(true);
    expect(result.request.generationConfig.thinkingConfig.thinkingBudget).toBe(32768);
  });

  test("Claude Opus 4.6 Thinking Low budget", () => {
    const openaiBody = {
      model: "antigravity-claude-opus-4-6-thinking-low",
      messages: [{ role: "user", content: "Hi" }]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    expect(result.request.generationConfig.thinkingConfig.thinkingBudget).toBe(8192);
  });

  test("Claude tool call transformation with ID", () => {
    const openaiBody = {
      model: "antigravity-claude-opus-4-6-thinking-high",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_abc123",
              type: "function",
              function: { name: "test_tool", arguments: "{}" }
            }
          ]
        }
      ]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    const funcCallPart = result.request.contents[0].parts.find((p: any) => p.functionCall);
    expect(funcCallPart).toBeDefined();
    expect(funcCallPart.functionCall.id).toBe("call_abc123");
  });

  test("Claude tool response transformation with ID", () => {
    const openaiBody = {
      model: "antigravity-claude-opus-4-6-thinking-high",
      messages: [
        {
          role: "tool",
          tool_call_id: "call_abc123",
          name: "test_tool",
          content: '{"result": "ok"}'
        }
      ]
    };

    const result = transformToGoogleBody(openaiBody, "p", false, "us-central1");
    const funcRespPart = result.request.contents[0].parts.find((p: any) => p.functionResponse);
    expect(funcRespPart).toBeDefined();
    expect(funcRespPart.functionResponse.id).toBe("call_abc123");
  });
});

describe("Unit Tests: transformGoogleEventToOpenAI", () => {
  test("Basic text response", () => {
    const googleData = {
      candidates: [{
        content: {
          parts: [{ text: "Hello world" }]
        },
        finishReason: "STOP"
      }]
    };

    const result = transformGoogleEventToOpenAI(googleData, "gemini-1.5-pro", "req-123");
    expect(result).not.toBeNull();
    expect(result.choices[0].delta.content).toBe("Hello world");
    expect(result.choices[0].finish_reason).toBe("stop");
  });

  test("Tool call response", () => {
    const googleData = {
      candidates: [{
        content: {
          parts: [{
            functionCall: {
              name: "get_weather",
              args: { location: "London" }
            }
          }]
        }
      }]
    };

    const result = transformGoogleEventToOpenAI(googleData, "gemini-1.5-pro");
    expect(result.choices[0].delta.tool_calls).toHaveLength(1);
    expect(result.choices[0].delta.tool_calls[0].function.name).toBe("get_weather");
    expect(JSON.parse(result.choices[0].delta.tool_calls[0].function.arguments).location).toBe("London");
  });

  test("Empty/Invalid response", () => {
    const googleData = { candidates: [] };
    const result = transformGoogleEventToOpenAI(googleData, "model");
    expect(result).toBeNull();
  });
});

describe("Unit Tests: Tool Call ID Normalization", () => {
  test("Normalizes invalid characters (colons, dots, spaces) to ^[a-zA-Z0-9_-]+$", () => {
    const { ToolCallIdNormalizer } = require("../../src/utils/normalizer");
    const normalizer = new ToolCallIdNormalizer(true);

    const invalidId = "sig:abc123def:call_xyz789.v1";
    const normalized = normalizer.normalize(invalidId);

    expect(normalized).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(normalized).toBe("sig_abc123def_call_xyz789_v1");
  });

  test("Maintains 1:1 consistent mapping across request lifecycle", () => {
    const { ToolCallIdNormalizer } = require("../../src/utils/normalizer");
    const normalizer = new ToolCallIdNormalizer(true);

    const rawId = "sig:thought_sig_99:call_weather:1";

    const normalized1 = normalizer.normalize(rawId);
    const normalized2 = normalizer.normalize(rawId);

    expect(normalized1).toBe(normalized2);
    expect(normalized1).toBe("sig_thought_sig_99_call_weather_1");
  });

  test("In-request normalization in transformToGoogleBody for assistant tool_calls and tool response", () => {
    const rawId = "sig:12345:tool_call_abc.1";
    const openaiBody = {
      model: "antigravity-claude-sonnet-4-6-thinking-high",
      messages: [
        {
          role: "assistant",
          tool_calls: [
            {
              id: rawId,
              type: "function",
              function: { name: "search", arguments: "{}" }
            }
          ]
        },
        {
          role: "tool",
          tool_call_id: rawId,
          name: "search",
          content: "search result"
        }
      ]
    };

    const result = transformToGoogleBody(openaiBody, "proj", false, "us-central1");
    
    const funcCallPart = result.request.contents[0].parts.find((p: any) => p.functionCall);
    const funcRespPart = result.request.contents[1].parts.find((p: any) => p.functionResponse);

    expect(funcCallPart.functionCall.id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(funcRespPart.functionResponse.id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(funcCallPart.functionCall.id).toBe(funcRespPart.functionResponse.id);
    expect(funcCallPart.functionCall.id).toBe("sig_12345_tool_call_abc_1");
  });
});

