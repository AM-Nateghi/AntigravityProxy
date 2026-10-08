import { generateFingerprint, getImpersonationHeaders } from "../utils/headers";
import { type AntigravityAccount } from "../auth/types";
import { getAccounts, saveAccounts } from "../auth/manager";
import { refreshAccessToken } from "../auth/oauth";
import { logPretty, logPrettyError } from "../utils/logger";

export async function fetchQuota(
    account: AntigravityAccount,
    retry = true,
): Promise<AntigravityAccount["quota"] | null> {
    if (!account.projectId || !account.accessToken) return null;

    if (!account.fingerprint || !account.fingerprint.clientMetadata?.sqmId) {
        account.fingerprint = generateFingerprint(account.email);
    }

    const quotaUrls = [
        "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
        "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels"
    ];

    for (const url of quotaUrls) {
        try {
            const res = await fetch(
                url,
                {
                    method: "POST",
                    headers: {
                        ...getImpersonationHeaders(
                            account.accessToken,
                            account.fingerprint,
                        ),
                        "User-Agent": "antigravity",
                    },
                    body: JSON.stringify({
                        project: account.projectId,
                    }),
                },
            );

            if (res.status === 401 && retry) {
                logPretty("QuotaAPI", `Quota fetch 401 for ${account.email}, refreshing token...`);
                try {
                    const tokens = await refreshAccessToken(account.refreshToken);
                    account.accessToken = tokens.access_token;
                    account.expiresAt = Date.now() + (tokens.expires_in * 1000);
                    await saveAccounts(getAccounts());
                    return fetchQuota(account, false); // Retry once
                } catch (e) {
                    logPrettyError(
                        "QuotaAPI",
                        `Failed to refresh token for ${account.email} during quota fetch`,
                        e,
                    );
                    return null;
                }
            }

            if (!res.ok) {
                logPrettyError(
                    "QuotaAPI",
                    `Quota fetch failed for ${account.email} at ${url}: ${res.status}`,
                );
                continue;
            }

            const data = await res.json();
            logPretty("QuotaAPI", `Official API models response for ${account.email} from ${url}`, data, Infinity);

            return parseQuotaResponse(data);
        } catch (e) {
            logPrettyError("QuotaAPI", `Error fetching quota for ${account.email} at ${url}`, e);
        }
    }
    return null;
}

function getNextMidnightPT(): string {
    const now = new Date();
    const ptDateStr = now.toLocaleString("en-US", {
        timeZone: "America/Los_Angeles",
    });
    const ptDate = new Date(ptDateStr);

    const midnightPT = new Date(ptDate);
    midnightPT.setHours(24, 0, 0, 0);

    const diffMs = midnightPT.getTime() - ptDate.getTime();
    return new Date(now.getTime() + diffMs).toISOString();
}

export interface ModelMetadata {
    id: string;
    displayName: string;
    primaryAlias: string;
    contextWindow: number;
    outputLimit: number;
    supportsThinking: boolean;
    thinkingBudget?: number;
    minThinkingBudget?: number;
    supportsImages: boolean;
    supportsVideo: boolean;
    recommended: boolean;
    provider: string;
    quota?: {
        remainingFraction: number;
        resetTime: string;
    };
}

export interface RegistryEntry {
    id: string;
    metadata: ModelMetadata;
    raw: any;
}

export const supportedModelsCache: Map<string, RegistryEntry> = new Map();
export const modelAliasMap: Map<string, string> = new Map();

function seedDefaultModels() {
    const defaultModels: Array<{
        id: string;
        name: string;
        provider: string;
        contextWindow?: number;
        outputLimit?: number;
        thinkingBudget?: number;
        minThinkingBudget?: number;
        supportsImages?: boolean;
    }> = [
        { id: "claude-opus-5.5-high", name: "Claude Opus 5.5 (High)", provider: "anthropic", contextWindow: 1000000, outputLimit: 128000, thinkingBudget: 32768, supportsImages: true },
        { id: "claude-opus-5.5-medium", name: "Claude Opus 5.5 (Medium)", provider: "anthropic", contextWindow: 1000000, outputLimit: 128000, thinkingBudget: 16384, supportsImages: true },
        { id: "claude-opus-5.5-low", name: "Claude Opus 5.5 (Low)", provider: "anthropic", contextWindow: 1000000, outputLimit: 128000, thinkingBudget: 2048, supportsImages: true },
        { id: "claude-sonnet-5.5-high", name: "Claude Sonnet 5.5 (High)", provider: "anthropic", contextWindow: 1000000, outputLimit: 128000, thinkingBudget: 32768, supportsImages: true },
        { id: "claude-sonnet-5.5-medium", name: "Claude Sonnet 5.5 (Medium)", provider: "anthropic", contextWindow: 1000000, outputLimit: 128000, thinkingBudget: 16384, supportsImages: true },
        { id: "claude-sonnet-5.5-low", name: "Claude Sonnet 5.5 (Low)", provider: "anthropic", contextWindow: 1000000, outputLimit: 128000, thinkingBudget: 2048, supportsImages: true },
        { id: "claude-opus-4.6-thinking", name: "Claude Opus 4.6 Thinking", provider: "anthropic", contextWindow: 250000, outputLimit: 64000, thinkingBudget: 1024, supportsImages: true },
        { id: "claude-sonnet-4.6-thinking", name: "Claude Sonnet 4.6 Thinking", provider: "anthropic", contextWindow: 250000, outputLimit: 64000, thinkingBudget: 1024, supportsImages: true },
        { id: "gemini-3.8-flash-tiered", name: "Gemini 3.8 Flash", provider: "google", contextWindow: 1048576, outputLimit: 65536, thinkingBudget: -1, minThinkingBudget: 32, supportsImages: true },
        { id: "gemini-3.7-flash-tiered", name: "Gemini 3.7 Flash", provider: "google", contextWindow: 1048576, outputLimit: 65536, thinkingBudget: -1, minThinkingBudget: 32, supportsImages: true },
        { id: "gemini-3.6-flash-tiered", name: "Gemini 3.6 Flash", provider: "google", contextWindow: 1048576, outputLimit: 65536, thinkingBudget: -1, minThinkingBudget: 32, supportsImages: true },
        { id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)", provider: "google", contextWindow: 1048576, outputLimit: 65535, thinkingBudget: 10001, minThinkingBudget: 128, supportsImages: true },
        { id: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)", provider: "google", contextWindow: 1048576, outputLimit: 65535, thinkingBudget: 1001, minThinkingBudget: 128, supportsImages: true },
        { id: "gemini-3.5-flash-high", name: "Gemini 3.5 Flash (High)", provider: "google", contextWindow: 1048576, outputLimit: 65536, thinkingBudget: 10000, minThinkingBudget: 32, supportsImages: true },
        { id: "gemini-3.5-flash-medium", name: "Gemini 3.5 Flash (Medium)", provider: "google", contextWindow: 1048576, outputLimit: 65536, thinkingBudget: 4000, minThinkingBudget: 32, supportsImages: true },
        { id: "gemini-3.5-flash-low", name: "Gemini 3.5 Flash (Low)", provider: "google", contextWindow: 1048576, outputLimit: 65536, thinkingBudget: 1000, minThinkingBudget: 32, supportsImages: true },
        { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", provider: "google", contextWindow: 1048576, outputLimit: 65535, thinkingBudget: -1, minThinkingBudget: 128, supportsImages: true },
        { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite", provider: "google", contextWindow: 1048576, outputLimit: 65535, supportsImages: false },
        { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)", provider: "openai", contextWindow: 131072, outputLimit: 32768, thinkingBudget: 8192, supportsImages: false }
    ];

    for (const dm of defaultModels) {
        if (!supportedModelsCache.has(dm.id)) {
            const primaryAlias = dm.id;
            const metadata: ModelMetadata = {
                id: dm.id,
                displayName: dm.name,
                primaryAlias,
                contextWindow: dm.contextWindow || 1048576,
                outputLimit: dm.outputLimit || 65536,
                thinkingBudget: dm.thinkingBudget,
                minThinkingBudget: dm.minThinkingBudget,
                supportsThinking: true,
                supportsImages: dm.supportsImages ?? true,
                supportsVideo: dm.provider === "google",
                recommended: true,
                provider: dm.provider,
                quota: {
                    remainingFraction: 1.0,
                    resetTime: getNextMidnightPT()
                }
            };
            supportedModelsCache.set(dm.id, { id: dm.id, metadata, raw: {} });
            registerModelAliases(dm.id, dm.name);
        }
    }
}
seedDefaultModels();

export function isIgnoredModel(id: string): boolean {
    const lower = id.toLowerCase();
    return (
        lower === "modelexperiments" ||
        lower.startsWith("template__system_prompts__") ||
        lower === "planning_mode_artifacts" ||
        lower === "communication_style" ||
        lower === "identity"
    );
}

function registerModelAliases(canonicalId: string, displayName: string) {
    const canonicalLower = canonicalId.toLowerCase();
    modelAliasMap.set(canonicalLower, canonicalId);
    
    if (displayName) {
        const displayLower = displayName.toLowerCase();
        modelAliasMap.set(displayLower, canonicalId);
        
        const normalizedDisplay = displayLower
            .replace(/\s*\([^)]*\)/g, (match) => {
                const inner = match.replace(/[()]/g, "").trim();
                return inner ? `-${inner}` : "";
            })
            .replace(/[^a-z0-9.]+/g, "-")
            .replace(/(^-|-$)/g, "");
            
        if (normalizedDisplay && normalizedDisplay !== canonicalLower) {
            modelAliasMap.set(normalizedDisplay, canonicalId);
        }
    }

    // If canonical model is a tiered model (e.g. gemini-3.7-flash-tiered), register all tier variations
    if (canonicalLower.includes("-tiered")) {
        const baseName = canonicalLower.replace(/-tiered$/, "");
        modelAliasMap.set(baseName, canonicalId);
        modelAliasMap.set(`${baseName}-low`, canonicalId);
        modelAliasMap.set(`${baseName}-medium`, canonicalId);
        modelAliasMap.set(`${baseName}-high`, canonicalId);
        modelAliasMap.set(`${baseName}-thinking`, canonicalId);
        modelAliasMap.set(`${baseName}-thinking-low`, canonicalId);
        modelAliasMap.set(`${baseName}-thinking-medium`, canonicalId);
        modelAliasMap.set(`${baseName}-thinking-high`, canonicalId);

        const formattedBase = baseName.replace(/-/g, " ");
        modelAliasMap.set(formattedBase, canonicalId);
        modelAliasMap.set(`${formattedBase} (low)`, canonicalId);
        modelAliasMap.set(`${formattedBase} (medium)`, canonicalId);
        modelAliasMap.set(`${formattedBase} (high)`, canonicalId);
    }

    // If canonical model has a tier suffix (e.g. gemini-3.1-pro-high or claude-opus-5.5-high), also register base name
    const tierMatch = canonicalLower.match(/^(.+)-(high|medium|low)$/);
    if (tierMatch) {
        const baseName = tierMatch[1];
        if (!modelAliasMap.has(baseName) || tierMatch[2] === "high") {
            modelAliasMap.set(baseName, canonicalId);
        }
    }

    // Register dynamic Claude aliases (all versions: 4.6, 5.5, future versions)
    const claudeMatch = canonicalLower.match(/claude-(opus|sonnet|haiku)-([0-9.]+)(?:-(high|medium|low|thinking))?/i) ||
                        canonicalLower.match(/claude-(opus|sonnet|haiku)-([0-9]+-[0-9]+)(?:-(high|medium|low|thinking))?/i);
    if (claudeMatch) {
        const variant = claudeMatch[1];
        const verRaw = claudeMatch[2];
        const tier = claudeMatch[3]; // "high" | "medium" | "low" | "thinking" | undefined
        const dotVer = verRaw.replace(/-/g, ".");
        const dashVer = verRaw.replace(/\./g, "-");

        const baseDot = `claude-${variant}-${dotVer}`;
        const baseDash = `claude-${variant}-${dashVer}`;

        if (tier) {
            modelAliasMap.set(`${baseDot}-${tier}`, canonicalId);
            modelAliasMap.set(`${baseDash}-${tier}`, canonicalId);
            modelAliasMap.set(`${baseDot}-thinking-${tier}`, canonicalId);
            modelAliasMap.set(`${baseDash}-thinking-${tier}`, canonicalId);
            
            // Map base names to canonicalId (if high or not set yet)
            if (!modelAliasMap.has(baseDot) || tier === "high") {
                modelAliasMap.set(baseDot, canonicalId);
                modelAliasMap.set(baseDash, canonicalId);
                modelAliasMap.set(`${baseDot}-thinking`, canonicalId);
                modelAliasMap.set(`${baseDash}-thinking`, canonicalId);
            }
        } else {
            modelAliasMap.set(baseDot, canonicalId);
            modelAliasMap.set(baseDash, canonicalId);
            modelAliasMap.set(`${baseDot}-thinking`, canonicalId);
            modelAliasMap.set(`${baseDash}-thinking`, canonicalId);
        }
    }
}

function parseQuotaResponse(data: any): AntigravityAccount["quota"] | null {
    let rawModels = data.availableModels || data.models || [];
    let entries: [string, any][] = [];
    if (!Array.isArray(rawModels) && typeof rawModels === "object") {
        entries = Object.entries(rawModels);
    } else {
        entries = rawModels.map((
            m: any,
        ) => [
            m.model?.name || m.displayName || m.displayMetadata?.label || "Unknown",
            m,
        ]);
    }

    const groups = new Map<string, any>();

    for (const [key, m] of entries) {
        const label = m.displayMetadata?.label || m.displayName || m.model?.displayName || m.model?.name || key || "Unknown";
        const lowerLabel = label.toLowerCase();

        if (label === "Unknown" || lowerLabel === "unknown") continue;

        const modelId = key.replace(/^(models\/|availableModels\/)/, "");
        if (isIgnoredModel(modelId)) continue;

        const supportsThinking = !!(m.model?.supportsThinking ?? m.supportsThinking ?? false);
        const supportsImages = !!(m.model?.supportsImages ?? m.supportsImages ?? false);
        const supportsVideo = !!(m.model?.supportsVideo ?? m.supportsVideo ?? false);
        const thinkingBudget = m.model?.thinkingBudget ?? m.thinkingBudget;
        const minThinkingBudget = m.model?.minThinkingBudget ?? m.minThinkingBudget;
        const maxTokens = m.model?.maxTokens ?? m.maxTokens ?? 1048576;
        const maxOutputTokens = m.model?.maxOutputTokens ?? m.maxOutputTokens ?? 8192;
        const recommended = !!(m.model?.recommended ?? m.recommended ?? false);
        const displayName = m.displayMetadata?.label || m.displayName || m.model?.displayName || label;

        let provider = "google";
        if (modelId.toLowerCase().includes("claude") || modelId.toLowerCase().includes("anthropic")) {
            provider = "anthropic";
        } else if (modelId.toLowerCase().includes("gpt") || modelId.toLowerCase().includes("openai")) {
            provider = "openai";
        }

        const quotaInfo = m.quotaInfo || {};
        const remainingFraction = quotaInfo.remainingFraction ?? 1.0;

        let resetTime = quotaInfo.quotaResetTime ||
            m.quotaResetTime ||
            quotaInfo.resetTime ||
            m.resetTime ||
            quotaInfo.nextResetTime ||
            m.nextResetTime ||
            quotaInfo.quota_reset_time ||
            m.quota_reset_time;

        if (typeof resetTime === "number") {
            if (resetTime < 10000000000) resetTime *= 1000;
            resetTime = new Date(resetTime).toISOString();
        }

        if (
            typeof resetTime === "string" && resetTime.endsWith("s") &&
            /^\d+/.test(resetTime)
        ) {
            const seconds = parseInt(resetTime, 10);
            if (!isNaN(seconds)) {
                resetTime = new Date(Date.now() + seconds * 1000).toISOString();
            }
        }

        if (!resetTime || Number.isNaN(new Date(resetTime).getTime())) {
            resetTime = getNextMidnightPT();
        }

        let primaryAlias = modelId;
        if (displayName) {
            primaryAlias = displayName
                .toLowerCase()
                .replace(/\s*\([^)]*\)/g, (match: string) => {
                    const inner = match.replace(/[()]/g, "").trim();
                    return inner ? `-${inner}` : "";
                })
                .replace(/[^a-z0-9.]+/g, "-")
                .replace(/(^-|-$)/g, "");
        }
        if (!primaryAlias) {
            primaryAlias = modelId;
        }

        const metadata: ModelMetadata = {
            id: modelId,
            displayName,
            primaryAlias,
            contextWindow: maxTokens,
            outputLimit: maxOutputTokens,
            supportsThinking,
            thinkingBudget,
            minThinkingBudget,
            supportsImages,
            supportsVideo,
            recommended,
            provider,
            quota: {
                remainingFraction,
                resetTime
            }
        };

        const entry: RegistryEntry = {
            id: modelId,
            metadata,
            raw: m
        };

        supportedModelsCache.set(modelId, entry);
        registerModelAliases(modelId, displayName);

        if (m.quotaInfo) {
            const limitName = quotaInfo.limitName || label;
            if (groups.has(limitName)) {
                const group = groups.get(limitName);
                if (!group.labels.includes(label)) {
                    group.labels.push(label);
                    group.labels.sort();
                    group.groupName = group.labels.join(" / ");
                }
            } else {
                const diffMs = Math.max(
                    0,
                    new Date(resetTime).getTime() - Date.now(),
                );
                const hours = Math.floor(diffMs / (1000 * 60 * 60));
                const minutes = Math.floor(
                    (diffMs % (1000 * 60 * 60)) / (1000 * 60),
                );
                const resetIn = `${hours}h ${minutes}m`;
                const pct = Math.round(remainingFraction * 100);
                const quotaLeft = `${pct}%`;

                groups.set(limitName, {
                    groupName: label,
                    labels: [label],
                    limit: quotaInfo.quotaLimit || "Unknown",
                    usage: quotaInfo.quotaUsage || "Unknown",
                    limitName: limitName,
                    remainingFraction: remainingFraction,
                    resetTime: resetTime,
                    quotaLeft,
                    resetIn,
                });
            }
        }
    }

    if (data.deprecatedModelIds && typeof data.deprecatedModelIds === "object") {
        for (const [oldId, mapping] of Object.entries(data.deprecatedModelIds)) {
            const newId = (mapping as any)?.newModelId;
            console.log(`[Deprecated] Found mapping: ${oldId} -> ${newId}`);
            if (newId && typeof newId === "string") {
                registerModelAliases(newId, oldId);
                console.log(`[Deprecated] Registered alias: ${newId} for ${oldId}`);
                
                // Ensure the deprecated model's replacement exists in the cache so it can be routed to properly
                if (!supportedModelsCache.has(newId) && supportedModelsCache.has(oldId)) {
                    console.log(`[Deprecated] Cloning metadata from ${oldId} to ${newId}`);
                    const oldEntry = supportedModelsCache.get(oldId)!;
                    supportedModelsCache.set(newId, {
                        ...oldEntry,
                        id: newId,
                        metadata: {
                            ...oldEntry.metadata,
                            id: newId,
                            primaryAlias: newId
                        }
                    });
                } else {
                    console.log(`[Deprecated] Cloning skipped. newId in cache: ${supportedModelsCache.has(newId)}, oldId in cache: ${supportedModelsCache.has(oldId)}`);
                }
            }
        }
    }

    const results = Array.from(groups.values()).map((g) => {
        const { labels, ...rest } = g;
        return rest;
    });

    results.sort((a, b) => a.groupName.localeCompare(b.groupName));
    return results.length > 0 ? results : null;
}

export async function refreshAllQuotas() {
    const accounts = getAccounts();

    await Promise.all(accounts.map(async (acc) => {
        if (acc.projectId) {
            const quota = await fetchQuota(acc);
            if (quota) {
                acc.quota = quota;
                await saveAccounts(getAccounts());
            }
        }
    }));
}

