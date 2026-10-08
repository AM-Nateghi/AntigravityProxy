import { compress } from "headroom-ai";
import { ToolCallIdNormalizer } from "./normalizer";
import { getProxyConfig } from "../config/manager";

export interface HeadroomCompressResult {
  messages: any[];
  tokens_saved: number;
  compression_ratio: number;
  compressed: boolean;
}

/**
 * Normalizes tool call IDs and performs inline Headroom context compression.
 * If Headroom is disabled or encounters any issue, falls back seamlessly to raw messages.
 */
export async function compressWithHeadroom(
  messages: any[],
  model: string,
  normalizeIds: boolean = true
): Promise<HeadroomCompressResult> {
  const config = getProxyConfig();

  // 1. Tool Call ID normalization (in-request ID shortening and sanitization)
  const toolCallNormalizer = new ToolCallIdNormalizer(normalizeIds);
  const normalizedMessages = messages.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    const cloned = { ...msg };

    if (cloned.tool_calls && Array.isArray(cloned.tool_calls)) {
      cloned.tool_calls = cloned.tool_calls.map((tc: any) => ({
        ...tc,
        id: toolCallNormalizer.normalize(tc.id)
      }));
    }

    if (cloned.tool_call_id) {
      cloned.tool_call_id = toolCallNormalizer.normalize(cloned.tool_call_id);
    }

    return cloned;
  });

  // Check if Headroom compression is enabled in proxy configuration
  if (!config.features?.headroomCompression) {
    return {
      messages: normalizedMessages,
      tokens_saved: 0,
      compression_ratio: 1,
      compressed: false
    };
  }

  // 2. Headroom inline compression step
  try {
    const result = await compress(normalizedMessages, {
      model: model || "gpt-4o",
      timeout: 5000,
      fallback: true
    });

    const tokens_saved =
      (result as any)?.tokens_saved ??
      (result as any)?.tokensSaved ??
      0;

    const compression_ratio =
      (result as any)?.compression_ratio ??
      (result as any)?.compressionRatio ??
      1;

    const compressed =
      (result as any)?.compressed ??
      (tokens_saved > 0 || (typeof compression_ratio === "number" && compression_ratio < 1));

    // Log savings metrics for monitoring (captured by proxy logger)
    console.log(
      `[Headroom] Model: ${model} | Tokens Saved: ${tokens_saved} | Compression Ratio: ${typeof compression_ratio === "number" ? compression_ratio.toFixed(4) : compression_ratio}`
    );

    const finalMessages =
      result && Array.isArray(result.messages) && result.messages.length > 0
        ? result.messages
        : normalizedMessages;

    return {
      messages: finalMessages,
      tokens_saved,
      compression_ratio,
      compressed
    };
  } catch (error: any) {
    // 3. Fallback to raw/normalized messages if compress() fails or is unreachable
    console.warn(
      `[Headroom] compress() failed or unavailable (${error?.message || error}), falling back to raw messages`
    );

    return {
      messages: normalizedMessages,
      tokens_saved: 0,
      compression_ratio: 1,
      compressed: false
    };
  }
}
