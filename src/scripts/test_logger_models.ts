import { sanitizeForLogging, formatPretty, logPretty } from "../utils/logger";
import { supportedModelsCache, isIgnoredModel } from "../api/quota";

// Test data simulating a Google Cloud Code API availableModels response
const sampleGoogleApiResponse = {
  availableModels: [
    {
      model: {
        name: "models/gemini-2.5-flash",
        displayName: "Gemini 2.5 Flash",
        supportsThinking: true,
        thinkingBudget: 2048,
        maxTokens: 1048576,
        maxOutputTokens: 8192,
        recommended: true
      },
      displayMetadata: {
        label: "Gemini 2.5 Flash"
      },
      quotaInfo: {
        remainingFraction: 0.85,
        quotaLimit: "1000",
        quotaUsage: "150",
        quotaResetTime: "2026-07-21T21:30:00Z"
      }
    },
    {
      model: {
        name: "models/claude-3-7-sonnet",
        displayName: "Claude 3.7 Sonnet",
        supportsThinking: true,
        maxTokens: 200000,
        maxOutputTokens: 16384
      },
      displayMetadata: {
        label: "Claude 3.7 Sonnet"
      }
      // Note: quotaInfo intentionally missing to test fallback handling
    },
    {
      model: {
        name: "models/gemini-2.5-pro-very-long-description",
        displayName: "Gemini 2.5 Pro with an extremely long description string that exceeds the one hundred and fifty characters limit that was requested by the user to be truncated in logs so that output stays clean and readable."
      },
      displayMetadata: {
        label: "Gemini 2.5 Pro"
      },
      quotaInfo: {
        remainingFraction: 0.5
      }
    }
  ]
};

console.log("=== TESTING SANITIZE & FORMAT PRETTY (MAX 150 CHARS PER STRING) ===");
const formatted = formatPretty(sampleGoogleApiResponse, 150);
console.log(formatted);

console.log("\n=== TESTING REGISTERED MODELS IN CACHE ===");
console.log(`Cached Models Count: ${supportedModelsCache.size}`);
for (const [id, entry] of supportedModelsCache.entries()) {
  console.log(`- Model ID: ${id} | Display: ${entry.metadata.displayName} | Provider: ${entry.metadata.provider} | PrimaryAlias: ${entry.metadata.primaryAlias}`);
}
