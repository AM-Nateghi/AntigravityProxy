import { expect, test, describe } from "bun:test";
import { generateCopilotConfig } from "../../src/utils/copilot";
import { resolveModelId } from "../../src/utils/transform";
import { supportedModelsCache } from "../../src/api/quota";

describe("Copilot Configuration & Model Resolution Tests", () => {
    test("generateCopilotConfig should return proper structure", () => {
        const config = generateCopilotConfig("http://localhost:3000");
        expect(Array.isArray(config)).toBe(true);
        expect(config.length).toBeGreaterThan(0);
        expect(config[0].vendor).toBe("customendpoint");
        expect(Array.isArray(config[0].models)).toBe(true);
    });

    test("Claude Opus 5.5 should be properly aggregated with multi-tier reasoning effort", () => {
        const config = generateCopilotConfig("http://localhost:3000");
        const models = config[0].models;
        const opus55 = models.find((m: any) => m.id === "claude-opus-5.5");

        expect(opus55).toBeDefined();
        expect(opus55.name).toBe("Claude Opus 5.5");
        expect(opus55.thinking).toBe(true);
        expect(opus55.supportsReasoningEffort).toEqual(["low", "medium", "high"]);
        expect(opus55.reasoningEffortFormat).toBe("chat-completions");
        expect(opus55.maxInputTokens).toBe(1000000);
        expect(opus55.maxOutputTokens).toBe(128000);
        expect(opus55.vision).toBe(true);
        expect(opus55.toolCalling).toBe(true);
    });

    test("Claude Sonnet 5.5 should be properly aggregated with multi-tier reasoning effort", () => {
        const config = generateCopilotConfig("http://localhost:3000");
        const models = config[0].models;
        const sonnet55 = models.find((m: any) => m.id === "claude-sonnet-5.5");

        expect(sonnet55).toBeDefined();
        expect(sonnet55.name).toBe("Claude Sonnet 5.5");
        expect(sonnet55.thinking).toBe(true);
        expect(sonnet55.supportsReasoningEffort).toEqual(["low", "medium", "high"]);
        expect(sonnet55.reasoningEffortFormat).toBe("chat-completions");
        expect(sonnet55.maxInputTokens).toBe(1000000);
        expect(sonnet55.maxOutputTokens).toBe(128000);
    });

    test("Claude 4.6 Thinking models should remain preserved as single-tier models", () => {
        const config = generateCopilotConfig("http://localhost:3000");
        const models = config[0].models;
        
        const opus46 = models.find((m: any) => m.id === "claude-opus-4.6-thinking");
        expect(opus46).toBeDefined();
        expect(opus46.thinking).toBe(true);
        expect(opus46.supportsReasoningEffort).toBeUndefined();

        const sonnet46 = models.find((m: any) => m.id === "claude-sonnet-4.6-thinking");
        expect(sonnet46).toBeDefined();
        expect(sonnet46.thinking).toBe(true);
        expect(sonnet46.supportsReasoningEffort).toBeUndefined();
    });

    test("Gemini Flash Lite models should be distinct from standard Flash", () => {
        const config = generateCopilotConfig("http://localhost:3000");
        const models = config[0].models;

        const flash35 = models.find((m: any) => m.id === "gemini-3.5-flash");
        const flashLite35 = models.find((m: any) => m.id === "gemini-3.5-flash-lite");

        expect(flash35).toBeDefined();
        expect(flashLite35).toBeDefined();
        expect(flashLite35.id).not.toBe(flash35.id);
        expect(flashLite35.name).toBe("Gemini 3.5 Flash Lite");

        const flashLite31 = models.find((m: any) => m.id === "gemini-3.1-flash-lite");
        expect(flashLite31).toBeDefined();
        expect(flashLite31.name).toBe("Gemini 3.1 Flash Lite");
    });

    test("resolveModelId should route Claude 5.5 with reasoning effort to corresponding tiered models", () => {
        expect(resolveModelId("claude-opus-5.5", "high")).toBe("claude-opus-5.5-high");
        expect(resolveModelId("claude-opus-5.5", "medium")).toBe("claude-opus-5.5-medium");
        expect(resolveModelId("claude-opus-5.5", "low")).toBe("claude-opus-5.5-low");

        expect(resolveModelId("claude-sonnet-5.5", "high")).toBe("claude-sonnet-5.5-high");
        expect(resolveModelId("claude-sonnet-5.5", "low")).toBe("claude-sonnet-5.5-low");

        // Without reasoning effort, base model maps to high tier
        expect(resolveModelId("claude-opus-5.5")).toBe("claude-opus-5.5-high");
        expect(resolveModelId("claude-sonnet-5.5")).toBe("claude-sonnet-5.5-high");

        // Dash variation
        expect(resolveModelId("claude-opus-5-5")).toBe("claude-opus-5.5-high");
        expect(resolveModelId("claude-opus-5-5-high")).toBe("claude-opus-5.5-high");

        // Flash Lite
        expect(resolveModelId("gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    });
});
