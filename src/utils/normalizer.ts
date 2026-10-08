/**
 * ToolCallIdNormalizer provides in-request dictionary mapping to normalize tool call IDs.
 * Ensures IDs strictly match Anthropic / Claude pattern ('^[a-zA-Z0-9_-]+$') while maintaining
 * exact 1:1 consistency between assistant tool_calls and user tool responses in a single request.
 */
export class ToolCallIdNormalizer {
  private map = new Map<string, string>();
  private counter = 0;
  private enabled: boolean;

  constructor(enabled: boolean = true) {
    this.enabled = enabled;
  }

  /**
   * Normalizes a tool call ID. Returns undefined if input is undefined/null.
   * If normalization is disabled, returns the original ID unchanged.
   */
  normalize(id: string | undefined): string | undefined {
    if (!id || !this.enabled) {
      return id;
    }

    // Return cached normalized ID if already processed in this request
    if (this.map.has(id)) {
      return this.map.get(id)!;
    }

    // Preserve Gemini thought signature prefix "sig:<signature>:" while normalizing the inner tool call ID
    if (id.startsWith("sig:")) {
      const parts = id.split(":");
      if (parts.length >= 3) {
        const prefix = parts.slice(0, 2).join(":");
        const rawId = parts.slice(2).join(":");
        const normalizedRaw = this.normalize(rawId);
        const finalId = `${prefix}:${normalizedRaw}`;
        this.map.set(id, finalId);
        return finalId;
      }
    }

    // If ID already matches strict pattern ^[a-zA-Z0-9_-]+$, keep it as-is
    if (/^[a-zA-Z0-9_-]+$/.test(id)) {
      this.map.set(id, id);
      return id;
    }

    // Replace all invalid characters (including colons, dots, spaces, etc.) with '_'
    let sanitized = id.replace(/[^a-zA-Z0-9_-]/g, '_');

    // Collapse multiple consecutive underscores into a single underscore for clean IDs
    sanitized = sanitized.replace(/_+/g, '_');

    // Ensure it is non-empty and valid
    if (!sanitized || sanitized === '_') {
      sanitized = `call_${++this.counter}_${Math.random().toString(36).substring(2, 8)}`;
    }

    // Avoid collision with existing values in this request map
    let finalId = sanitized;
    let collisionCounter = 1;
    const existingValues = new Set(this.map.values());
    while (existingValues.has(finalId)) {
      finalId = `${sanitized}_${collisionCounter++}`;
    }

    this.map.set(id, finalId);
    console.log(`[ToolCallNormalizer] Normalized tool ID: "${id}" -> "${finalId}"`);
    return finalId;
  }
}
