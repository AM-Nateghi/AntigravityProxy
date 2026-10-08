import { supportedModelsCache, isIgnoredModel } from "../api/quota";

export interface CopilotModelConfig {
    id: string;
    name: string;
    url: string;
    toolCalling: boolean;
    vision: boolean;
    maxInputTokens: number;
    maxOutputTokens: number;
    thinking?: boolean;
    supportsReasoningEffort?: string[];
    reasoningEffortFormat?: string;
}

export function generateCopilotConfig(baseUrl: string = "http://localhost:3000"): any[] {
    const chatCompletionsUrl = `${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;
    const discovered = new Map<string, {
        id: string;
        name: string;
        family: string;
        versionWeight: number;
        vision: boolean;
        thinking: boolean;
        supportsReasoningEffort?: string[];
        maxInputTokens: number;
        maxOutputTokens: number;
    }>();

    for (const [key, entry] of supportedModelsCache.entries()) {
        const meta = entry.metadata;
        const rawId = key.toLowerCase();

        // Skip internal/tab/autocomplete/deprecated placeholder models
        if (
            isIgnoredModel(rawId) ||
            rawId.startsWith("tab_") ||
            rawId.startsWith("tab-") ||
            rawId.startsWith("chat_") ||
            rawId.startsWith("chat-") ||
            rawId.startsWith("models/") ||
            rawId.includes("lite-preview") ||
            rawId.includes("placeholder")
        ) {
            continue;
        }

        // Canonical ID convergence & normalization
        let id = rawId;
        let name = meta.displayName || rawId;
        let family = "other";
        let versionWeight = 0;
        let isVision = meta.supportsImages !== false;
        let isThinking = meta.supportsThinking !== false;
        let maxInput = meta.contextWindow || 1048576;
        let maxOutput = meta.outputLimit || 65536;
        let reasoningTiers: string[] | undefined = undefined;

        // 1. Claude Family (Dynamic Parsing for Opus / Sonnet / Haiku & all versions)
        if (rawId.includes("claude")) {
            family = "claude";
            const claudeMatch = rawId.match(/claude-(?:(opus|sonnet|haiku)-([0-9]+(?:[.-][0-9]+)*)|([0-9]+(?:[.-][0-9]+)*)-(opus|sonnet|haiku))(?:-(high|medium|low|thinking))?/i);
            
            if (claudeMatch) {
                const variant = (claudeMatch[1] || claudeMatch[4]).toLowerCase();
                const verRaw = claudeMatch[2] || claudeMatch[3];
                const ver = verRaw.replace(/-/g, ".");
                const tierOrSuffix = claudeMatch[5]?.toLowerCase();
                const verNum = parseFloat(ver) || 0;
                const variantCap = variant.charAt(0).toUpperCase() + variant.slice(1);

                isThinking = true;
                maxInput = meta.contextWindow || (verNum >= 5 ? 1000000 : 250000);
                maxOutput = meta.outputLimit || (verNum >= 5 ? 128000 : 64000);
                versionWeight = 1000 + (verNum * 100) + (variant === "opus" ? 10 : (variant === "sonnet" ? 5 : 0));

                if (tierOrSuffix && ["high", "medium", "low"].includes(tierOrSuffix)) {
                    id = `claude-${variant}-${ver}`;
                    name = `Claude ${variantCap} ${ver}`;
                    reasoningTiers = [tierOrSuffix];
                } else if (verNum < 5) {
                    id = `claude-${variant}-${ver}-thinking`;
                    name = `Claude ${variantCap} ${ver} Thinking`;
                    reasoningTiers = undefined;
                } else {
                    id = `claude-${variant}-${ver}`;
                    name = `Claude ${variantCap} ${ver}`;
                    reasoningTiers = undefined;
                }
            } else {
                id = rawId;
                name = meta.displayName || rawId;
                versionWeight = 1000;
                isThinking = true;
                maxInput = meta.contextWindow || 250000;
                maxOutput = meta.outputLimit || 64000;
            }
        }
        // 2. Gemini Family (Dynamic Sub-variant & Tier Parsing)
        else if (rawId.includes("gemini")) {
            family = "gemini";
            const verMatch = rawId.match(/gemini-([0-9.]+)/i);
            const ver = verMatch ? verMatch[1] : "";
            const verNum = parseFloat(ver) || 0;

            // Ignore legacy test models
            if (verNum < 2.5 || ver === "3.0") continue;

            const isFlashLite = rawId.includes("flash-lite");
            const isFlashImage = rawId.includes("flash-image");
            const isFlash = rawId.includes("flash") && !isFlashLite && !isFlashImage;
            const isPro = rawId.includes("pro") || (!isFlash && !isFlashLite && !isFlashImage);

            let typeKey = "flash";
            let typeStr = "Flash";
            let typeWeight = 2;

            if (isFlashLite) {
                typeKey = "flash-lite";
                typeStr = "Flash Lite";
                typeWeight = 1;
            } else if (isFlashImage) {
                typeKey = "flash-image";
                typeStr = "Flash Image";
                typeWeight = 0;
            } else if (isPro) {
                typeKey = "pro";
                typeStr = "Pro";
                typeWeight = 3;
            }

            id = `gemini-${ver}-${typeKey}`;
            name = `Gemini ${ver} ${typeStr}`;
            versionWeight = 500 + (verNum * 10) + typeWeight;

            // Check for explicit tier suffixes: -high, -medium, -low
            const tierSuffixMatch = rawId.match(/-(high|medium|low)$/i);
            if (tierSuffixMatch) {
                reasoningTiers = [tierSuffixMatch[1].toLowerCase()];
            } else if (rawId.includes("-tiered")) {
                reasoningTiers = ["low", "medium", "high"];
            } else if (ver === "3.1" && isPro) {
                reasoningTiers = ["low", "high"];
            } else if (isThinking && meta.thinkingBudget === -1) {
                reasoningTiers = ["low", "medium", "high"];
            } else if (isThinking && (rawId.includes("3.") || rawId.includes("2.5"))) {
                if (!isFlashLite && !isFlashImage) {
                    reasoningTiers = ["low", "medium", "high"];
                }
            }
        }
        // 3. GPT Family
        else if (rawId.includes("gpt")) {
            family = "gpt";
            isVision = meta.supportsImages === true;
            maxInput = meta.contextWindow || 131072;
            maxOutput = meta.outputLimit || 32768;
            if (rawId.includes("oss")) {
                id = "gpt-oss-120b-medium";
                name = "GPT-OSS 120B (Medium)";
                versionWeight = 100;
                isThinking = true;
                reasoningTiers = undefined; // GPT-OSS is fixed to medium tier
            } else {
                id = rawId;
                name = meta.displayName || rawId;
                versionWeight = 90;
            }
        } else {
            continue;
        }

        // Merge discovered capability into canonical model entry
        if (!discovered.has(id)) {
            discovered.set(id, {
                id,
                name,
                family,
                versionWeight,
                vision: isVision,
                thinking: isThinking,
                supportsReasoningEffort: reasoningTiers ? [...reasoningTiers] : undefined,
                maxInputTokens: maxInput,
                maxOutputTokens: maxOutput
            });
        } else {
            const existing = discovered.get(id)!;
            existing.vision = existing.vision || isVision;
            existing.thinking = existing.thinking || isThinking;
            if (reasoningTiers && reasoningTiers.length > 0) {
                const tierSet = new Set(existing.supportsReasoningEffort || []);
                for (const t of reasoningTiers) tierSet.add(t);
                const order = ["low", "medium", "high"];
                existing.supportsReasoningEffort = Array.from(tierSet).sort((a, b) => order.indexOf(a) - order.indexOf(b));
            }
            existing.maxInputTokens = Math.max(existing.maxInputTokens, maxInput);
            existing.maxOutputTokens = Math.max(existing.maxOutputTokens, maxOutput);
        }
    }

    // Sort by family priority (Claude -> Gemini -> GPT) and version descending
    const sortedList = Array.from(discovered.values()).sort((a, b) => {
        if (a.family !== b.family) {
            const famOrder: Record<string, number> = { claude: 1, gemini: 2, gpt: 3, other: 4 };
            return (famOrder[a.family] || 99) - (famOrder[b.family] || 99);
        }
        return b.versionWeight - a.versionWeight;
    });

    const models: CopilotModelConfig[] = sortedList.map(m => {
        const item: CopilotModelConfig = {
            id: m.id,
            name: m.name,
            url: chatCompletionsUrl,
            toolCalling: true,
            vision: m.vision,
            maxInputTokens: m.maxInputTokens,
            maxOutputTokens: m.maxOutputTokens
        };

        if (m.thinking) {
            item.thinking = true;
            if (m.supportsReasoningEffort && m.supportsReasoningEffort.length > 0) {
                item.supportsReasoningEffort = m.supportsReasoningEffort;
                item.reasoningEffortFormat = "chat-completions";
            }
        }

        return item;
    });

    return [
        {
            name: "Antigravity Proxy",
            vendor: "customendpoint",
            apiKey: "${input:chat.lm.secret.ca4007e}",
            models
        }
    ];
}
