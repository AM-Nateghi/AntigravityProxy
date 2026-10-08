#!/usr/bin/env bun
import { loadProxyConfig, getProxyConfig, updateProxyConfig } from "./config/manager";

await loadProxyConfig();

const pkg = await Bun.file("package.json").json();
const APP_VERSION = pkg.version || "0.0.0";

import { initManager, getBestAccount, updateAccountUsage, addAccount, getAccounts, removeAccount, getStrategy, setStrategy, saveAccounts, emitAccountFlash, eventBus, getEarliestReset, markCooldown, ensureFingerprint, regenerateFingerprint, getCooldowns, resetAccount, flagAccountChallenge, flagModelUnsupported, updateAccountProject, getFamilyName, resetAllCooldowns } from "./auth/manager";
import { type SelectionStrategy, type AntigravityAccount } from "./auth/types";
import { generateAuthUrl, exchangeCode, getUserEmail, getProjectId } from "./auth/oauth";
import { transformToGoogleBody, transformGoogleEventToOpenAI, createOpenAIStreamTransformer, getOriginalToolName } from "./utils/transform";
import { compressWithHeadroom } from "./utils/headroom";
import { getImpersonationHeaders, getGeminiCliHeaders, generateFingerprint } from "./utils/headers";
import { refreshAllQuotas, fetchQuota, supportedModelsCache, modelAliasMap } from "./api/quota";
import { generateCopilotConfig } from "./utils/copilot";
import { formatPretty, sanitizeForLogging, logPretty, appendLogToFile } from "./utils/logger";
import { parseGoogleError } from "./utils/errors";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const disabledEndpoints = new Map<string, number>();

function redactGooglePayload(payload: any): any {
    if (!payload) return payload;
    try {
        const cloned = JSON.parse(JSON.stringify(payload));
        if (cloned.contents) {
            for (const content of cloned.contents) {
                if (content.parts) {
                    for (const part of content.parts) {
                        if (part.text !== undefined) {
                            part.text = `[REDACTED TEXT (${part.text.length} chars)]`;
                        }
                        if (part.inlineData && part.inlineData.data) {
                            part.inlineData.data = `[REDACTED BASE64 (${part.inlineData.data.length} chars)]`;
                        }
                    }
                }
            }
        }
        if (cloned.request && cloned.request.contents) {
            for (const content of cloned.request.contents) {
                if (content.parts) {
                    for (const part of content.parts) {
                        if (part.text !== undefined) {
                            part.text = `[REDACTED TEXT (${part.text.length} chars)]`;
                        }
                        if (part.inlineData && part.inlineData.data) {
                            part.inlineData.data = `[REDACTED BASE64 (${part.inlineData.data.length} chars)]`;
                        }
                    }
                }
            }
        }
        if (cloned.request && cloned.request.systemInstruction && cloned.request.systemInstruction.parts) {
            for (const part of cloned.request.systemInstruction.parts) {
                if (part.text !== undefined) {
                    part.text = `[REDACTED SYSTEM TEXT (${part.text.length} chars)]`;
                }
            }
        }
        if (cloned.systemInstruction && cloned.systemInstruction.parts) {
            for (const part of cloned.systemInstruction.parts) {
                if (part.text !== undefined) {
                    part.text = `[REDACTED SYSTEM TEXT (${part.text.length} chars)]`;
                }
            }
        }
        return cloned;
    } catch (e) {
        return "[Redaction Failed]";
    }
}

function saveDebugHttpTransaction(
    arg1: string,
    arg2: any,
    arg3: any,
    arg4?: any,
    arg5?: any,
    arg6?: any,
    arg7?: any
) {
    if (process.env.DEBUG_HTTP !== "true") return;

    try {
        const dir = join(process.cwd(), "debug_logs");
        mkdirSync(dir, { recursive: true });
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        
        let filepath = "";
        let logPayload: any = {};

        if (typeof arg4 === "object" && arg4 !== null) {
            // Called as: (requestId, endpoint, headers, requestBody, responseStatus, responseHeaders, responseBodyText)
            filepath = join(dir, `http-${timestamp}-${arg1}.json`);
            logPayload = {
                timestamp: new Date().toISOString(),
                requestId: arg1,
                endpoint: arg2,
                headers: arg3,
                request: redactGooglePayload(arg4),
                response: {
                    status: arg5,
                    headers: arg6,
                    body: typeof arg7 === "string" ? arg7.slice(0, 500) : arg7
                }
            };
        } else {
            // Called as: (accountEmail, requestPayload, responseStatus, responseHeaders, responseBody)
            filepath = join(dir, `http-${timestamp}.json`);
            logPayload = {
                timestamp: new Date().toISOString(),
                accountEmail: arg1,
                request: redactGooglePayload(arg2),
                response: {
                    status: arg3,
                    headers: arg4,
                    body: typeof arg5 === "string" ? arg5.slice(0, 500) : arg5
                }
            };
        }

        writeFileSync(filepath, JSON.stringify(logPayload, null, 2), "utf8");
        console.log(`[Debug HTTP] Saved transaction to ${filepath}`);
    } catch (e) {
        console.error(`[Debug HTTP] Failed to save transaction:`, e);
    }
}
const debugSaveHttpTransaction = saveDebugHttpTransaction;

const logBuffer: string[] = [];
const MAX_LOGS = 200;

function captureLog(level: string, args: any[]) {
    try {
        const msg = args.map(a => {
            if (typeof a === 'object') {
                return formatPretty(a, 150);
            }
            if (typeof a === 'string' && a.length > 150) {
                return `${a.slice(0, 150)}... [truncated ${a.length - 150} chars]`;
            }
            return String(a);
        }).join(' ');
        const line = `[${new Date().toLocaleTimeString()}] [${level.toUpperCase()}] ${msg}`;
        
        logBuffer.push(line);
        if (logBuffer.length > MAX_LOGS) logBuffer.shift();
        
        appendLogToFile(line);
        eventBus.emit('log', line);
    } catch (e) {
    }
}



const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

console.log = (...args) => { originalLog(...args); captureLog('info', args); };
console.error = (...args) => { originalError(...args); captureLog('error', args); };
console.warn = (...args) => { originalWarn(...args); captureLog('warn', args); };

// Global fetch interceptor to log all requests to Google APIs
const originalFetch = globalThis.fetch;
(globalThis.fetch as any) = async function (input: string | URL | Request, init?: RequestInit): Promise<Response> {
    let url = "";
    if (typeof input === "string") {
        url = input;
    } else if (input instanceof URL) {
        url = input.toString();
    } else {
        url = (input as any).url || "";
    }

    if (url.includes("googleapis.com")) {
        const method = init?.method || (typeof input === "object" && "method" in input ? (input as any).method : "GET");
        console.log(`[Google Outbound] Sending ${method} ${url}`);
        
        try {
            const response = await originalFetch(input, init);
            console.log(`[Google Outbound Response] ${method} ${url} -> Status: ${response.status}`);
            
            const isStream = url.includes("streamGenerateContent");
            if (!isStream) {
                const cloned = response.clone();
                try {
                    const rawBody = await cloned.text();
                    console.log(`[Google Outbound Raw Response Body] ${method} ${url}:\n${rawBody}`);
                } catch (e: any) {
                    console.error(`[Google Outbound] Failed to read raw body for ${url}:`, e.message);
                }
            }
            return response;
        } catch (error) {
            console.error(`[Google Outbound Error] ${method} ${url}:`, error);
            throw error;
        }
    }
    return originalFetch(input, init);
};

await initManager();

const proxyConfig = getProxyConfig();

setInterval(refreshAllQuotas, proxyConfig.quota.refreshIntervalMs);
// Initial quota refresh on startup
await refreshAllQuotas();

Bun.serve({
  port: 3000,
  hostname: "0.0.0.0",
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const cleanPath = url.pathname.replace(/\/+/g, "/");
    console.log(`[${new Date().toISOString()}] ${req.method} ${cleanPath} - Agent: ${req.headers.get("user-agent")}`);

    if (req.method === "OPTIONS") {
        return new Response(null, {
            headers: {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS, DELETE",
                "Access-Control-Allow-Headers": "*",
                "Access-Control-Max-Age": "86400",
            }
        });
    }
    if (cleanPath === "/oauth/start") {
      return Response.redirect(generateAuthUrl());
    }

    if (cleanPath === "/v1/copilot-config" || (cleanPath === "/v1/models" && url.searchParams.get("type") === "copilot")) {
        const protocol = url.protocol || "http:";
        const host = req.headers.get("host") || "localhost:3000";
        const baseUrl = `${protocol}//${host}`;
        const copilotConfig = generateCopilotConfig(baseUrl);

        return new Response(JSON.stringify(copilotConfig, null, 2), {
            headers: {
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Headers": "*"
            }
        });
    }

    if (cleanPath === "/v1/models") {
        const type = url.searchParams.get("type");

        if (type === "opencode") {
            const opencodeModels: Record<string, any> = {};
            const entries = Array.from(supportedModelsCache.values());
            entries.sort((a, b) => a.metadata.primaryAlias.localeCompare(b.metadata.primaryAlias));

            for (const entry of entries) {
                const meta = entry.metadata;
                const friendlyName = meta.displayName.replace(/[()]/g, "").trim().replace(/\s+/g, " ");
                opencodeModels[meta.primaryAlias] = {
                    name: friendlyName,
                    limit: {
                        context: meta.contextWindow,
                        output: meta.outputLimit
                    }
                };
            }

            return new Response(JSON.stringify({
                models: opencodeModels
            }, null, 2), { headers: { 
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Headers": "*"
            } });
        }

        const uniqueModels = new Map<string, any>();
        for (const entry of supportedModelsCache.values()) {
            const meta = entry.metadata;
            if (!uniqueModels.has(meta.primaryAlias)) {
                uniqueModels.set(meta.primaryAlias, {
                    id: meta.primaryAlias,
                    object: "model",
                    created: Math.floor(Date.now() / 1000),
                    owned_by: meta.provider,
                    context_window: meta.contextWindow,
                    output_limit: meta.outputLimit,
                    supportsThinking: meta.supportsThinking,
                    thinkingBudget: meta.thinkingBudget,
                    minThinkingBudget: meta.minThinkingBudget,
                    supportsImages: meta.supportsImages,
                    supportsVideo: meta.supportsVideo,
                    recommended: meta.recommended,
                    quota: meta.quota
                });
            }
        }
        const models = Array.from(uniqueModels.values());

        // Sort by ID for presentation consistency
        models.sort((a, b) => a.id.localeCompare(b.id));

        return new Response(JSON.stringify({
            object: "list",
            data: models
        }), { headers: { 
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "*"
        } });
    }

    if (cleanPath === "/v1/chat/completions" && req.method === "POST") {
      const openaiBody = await req.json() as any;
      const requestId = "chatcmpl-" + Math.random().toString(36).substring(7);
      
      const config = getProxyConfig();

      // Inline Headroom context compression step (after ID normalization and existing logic)
      if (Array.isArray(openaiBody.messages) && openaiBody.messages.length > 0) {
        const headroomResult = await compressWithHeadroom(
          openaiBody.messages,
          openaiBody.model,
          config.features?.normalizeToolCallIds !== false
        );
        openaiBody.messages = headroomResult.messages;
      }

      const modelLower = openaiBody.model.toLowerCase();
      const isClaudeModel = modelLower.includes("claude");
      const isGptModel = modelLower.includes("gpt");

      let useCliPool = false;
      
      const sandboxKeywords = config.models?.routing?.sandboxKeywords || ["gpt", "antigravity", "image"];
      const cliKeywords = config.models?.routing?.cliKeywords || ["claude", "-preview"];
      
      const isExplicitSandboxModel = sandboxKeywords.some((kw: string) => modelLower.includes(kw.toLowerCase()));
      const isExplicitCliModel = cliKeywords.some((kw: string) => modelLower.includes(kw.toLowerCase()));

      if (isExplicitSandboxModel) {
          useCliPool = false;
      } else if (isExplicitCliModel || isClaudeModel) {
          useCliPool = true;
      } else {
          const versionMatch = modelLower.match(/gemini-([0-9.]+)/);
          const version = versionMatch ? parseFloat(versionMatch[1]) : null;
          
          const isLegacyCliGemini = version !== null && version < 3;
          useCliPool = isLegacyCliGemini;
      }
      
       let attempts = 0;
       let aggressive = false;
       const availableAccountsCount = getAccounts().length;
       const MAX_ATTEMPTS = Math.max(config.retry.maxAttempts, availableAccountsCount);
       
       const triedEmails: string[] = [];
       const attemptLogs: Array<{
           email: string;
           status: number;
           reason: string;
           google_status?: string;
           message?: string;
           details?: any;
           endpoint?: string;
           target_model?: string;
           request_type?: string;
       }> = [];
       let systemicErrorCount = 0;
      
      // GPT and Claude models are Sandbox-preferred. Explicit antigravity- models are also Sandbox-only.
      const isExplicitAntigravity = modelLower.includes("antigravity-");
      const isSandboxOnlyModel = modelLower.includes("gpt") || isExplicitAntigravity;
      const isCliOnlyModel = isClaudeModel;
      const CLAUDE_REGIONS = ["us-central1", "us-east5", "europe-west1"];
      
      const clientId = req.headers.get("x-client-id") || url.searchParams.get("client_id") || "unknown";
      const firstMsg = openaiBody.messages?.[0]?.content || "";
      const userIdent = openaiBody.user || clientId;
      const stableSeed = `${userIdent}:${typeof firstMsg === 'string' ? firstMsg : JSON.stringify(firstMsg)}`;
      const sessionId = firstMsg ? new Bun.CryptoHasher("sha256").update(stableSeed).digest("hex") : crypto.randomUUID();

        let lastStatus = 0;
        let lastGoogleUrl = "";

        while (attempts < MAX_ATTEMPTS) {
            attempts++;

            if (attempts > 1) {
                const delayMs = Math.min(500 * attempts, 3000);
                await new Promise(r => setTimeout(r, delayMs));
                
                if (!isSandboxOnlyModel && !isCliOnlyModel && lastStatus !== 503) {
                    useCliPool = !useCliPool;
                    console.log(`[Switch] Switching to ${useCliPool ? 'CLI' : 'Sandbox'} pool for attempt ${attempts}`);
                } else {
                    console.log(`[Switch] Skipping pool switch for ${isCliOnlyModel ? 'CLI-only' : 'sandbox-only'} model (attempt ${attempts})`);
                }
            }

            let account = await getBestAccount(useCliPool ? "cli" : "sandbox", openaiBody.model, clientId, triedEmails, true);
            
            if (!account && !isSandboxOnlyModel && !isCliOnlyModel) {
                console.log(`[Manager] No READY accounts in ${useCliPool ? 'CLI' : 'Sandbox'} pool, trying the other pool first...`);
                const otherPool = useCliPool ? "sandbox" : "cli";
                account = await getBestAccount(otherPool, openaiBody.model, clientId, triedEmails, true);
                if (account) {
                    useCliPool = !useCliPool;
                    console.log(`[Switch] Found ready account in ${useCliPool ? 'CLI' : 'Sandbox'} pool.`);
                }
            }

            if (!account) {
                account = await getBestAccount(useCliPool ? "cli" : "sandbox", openaiBody.model, clientId, triedEmails, false);
            }
            
            if (!account || !account.accessToken) {
                if (attempts < MAX_ATTEMPTS) {
                    console.log(`[Switch] Exhausted all accounts in both pools, retrying...`);
                    triedEmails.length = 0;
                    continue; 
                }
                break;
            }

            const SANDBOX_ENDPOINTS = Array.isArray(config.endpoints.sandbox) ? config.endpoints.sandbox : [config.endpoints.sandbox];
            const CLI_ENDPOINTS = Array.isArray(config.endpoints.cli) ? config.endpoints.cli : [config.endpoints.cli];
            
            let GOOGLE_URL: string;
            if (useCliPool) {
                const activeCliEndpoints = CLI_ENDPOINTS.filter(ep => {
                    const key = `${account.email}:${ep}`;
                    const disabledUntil = disabledEndpoints.get(key);
                    return !disabledUntil || Date.now() > disabledUntil;
                });
                const endpointsToUse = activeCliEndpoints.length > 0 ? activeCliEndpoints : CLI_ENDPOINTS;
                const cliEndpointIndex = Math.min(attempts - 1, endpointsToUse.length - 1);
                GOOGLE_URL = endpointsToUse[cliEndpointIndex];
            } else {
                const activeSandboxEndpoints = SANDBOX_ENDPOINTS.filter(ep => {
                    const key = `${account.email}:${ep}`;
                    const disabledUntil = disabledEndpoints.get(key);
                    return !disabledUntil || Date.now() > disabledUntil;
                });
                const endpointsToUse = activeSandboxEndpoints.length > 0 ? activeSandboxEndpoints : SANDBOX_ENDPOINTS;
                const sandboxEndpointIndex = Math.min(attempts - 1, endpointsToUse.length - 1);
                GOOGLE_URL = endpointsToUse[sandboxEndpointIndex];
            }

            if (lastStatus === 503) {
                console.log(`[Capacity] Retrying account ${account.email} on next endpoint ${GOOGLE_URL.split('/')[2]}...`);
            } else {
                triedEmails.push(account.email);
            }


          if (isClaudeModel && !GOOGLE_URL.includes("v1internal")) {
              console.warn(`[Warning] Claude model ${openaiBody.model} is being routed to a non-v1internal endpoint: ${GOOGLE_URL}`);
          }

          let effectiveProjectId = account.projectId!;
          ensureFingerprint(account);
          
          const googleBody = transformToGoogleBody(openaiBody, effectiveProjectId, useCliPool, "", sessionId, aggressive); 

          const isClaudeModelTarget = googleBody.model.toLowerCase().includes("claude");
          const headers = (useCliPool && !isClaudeModelTarget)
            ? getGeminiCliHeaders(account.accessToken!, account.fingerprint!)
            : getImpersonationHeaders(account.accessToken!, account.fingerprint!, googleBody.model);

          console.log(`[Request] Model: ${openaiBody.model} | Account: ${account.email} | Project: ${effectiveProjectId} | Attempt: ${attempts}/${MAX_ATTEMPTS} | Pool: ${useCliPool ? 'CLI' : 'Sandbox'} | Endpoint: ${GOOGLE_URL.split('/')[2]} | Target Model: ${googleBody.model}`);

          if (process.env.DEBUG === "true" || (config.features as any)?.debug === true) {
               console.log(`[Validation] Upstream Request Detail:`);
               console.log(`  Endpoint: ${GOOGLE_URL}`);
               console.log(`  Target Model (Google): ${googleBody.model}`);
               console.log(`  Resolved Model: ${openaiBody.model}`);
               
               const thinkingConfig = googleBody.generationConfig?.thinkingConfig;
               console.log(`  Thinking Config: ${thinkingConfig ? JSON.stringify(thinkingConfig) : "none"}`);
               
               const genConfig = { ...googleBody.generationConfig };
               if (genConfig.thinkingConfig) delete genConfig.thinkingConfig;
               console.log(`  Generation Config: ${JSON.stringify(genConfig)}`);
               
               const tools = googleBody.tools;
               console.log(`  Tools: ${tools ? `${tools.length} tool(s)` : "none"}`);
               
               let totalParts = 0;
               let textPartsCount = 0;
               let inlineDataPartsCount = 0;
               let fileDataPartsCount = 0;
               let otherPartsCount = 0;
               const mimeTypes: string[] = [];

               if (googleBody.contents) {
                   for (const content of googleBody.contents) {
                       if (content.parts) {
                           for (const part of content.parts) {
                               totalParts++;
                               if (part.text !== undefined) {
                                   textPartsCount++;
                               } else if (part.inlineData) {
                                   inlineDataPartsCount++;
                                   if (part.inlineData.mimeType) mimeTypes.push(part.inlineData.mimeType);
                               } else if (part.fileData) {
                                   fileDataPartsCount++;
                                   if (part.fileData.mimeType) mimeTypes.push(part.fileData.mimeType);
                               } else {
                                   otherPartsCount++;
                               }
                           }
                       }
                   }
               }
               
               console.log(`  Contents Summary: ${googleBody.contents?.length || 0} messages, ${totalParts} parts total`);
               console.log(`  Attachments Summary: ${inlineDataPartsCount + fileDataPartsCount} attachment(s) total (${inlineDataPartsCount} inline, ${fileDataPartsCount} file/uri references)`);
               if (mimeTypes.length > 0) {
                   console.log(`    Attachment MimeTypes: ${Array.from(new Set(mimeTypes)).join(", ")}`);
               }
          }

          const timeoutKey = Object.keys(config.models.timeouts || {}).find(k => openaiBody.model.toLowerCase().includes(k)) || 'default';
          const timeoutMs = (config.models.timeouts && config.models.timeouts[timeoutKey]) || 30000;
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

          try {
            if (config.features.jitterEnabled) {
              const jitterMs = config.features.jitterMinMs + Math.random() * (config.features.jitterMaxMs - config.features.jitterMinMs);
              await new Promise(r => setTimeout(r, jitterMs));
            }

            const googleRes = await fetch(GOOGLE_URL, {
              method: "POST",
              headers: headers,
              body: JSON.stringify(googleBody),
              signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!googleRes.ok) {
                const errText = await googleRes.text();
                const parsedError = parseGoogleError(errText);
                const status = googleRes.status;
                lastStatus = status;
                lastGoogleUrl = GOOGLE_URL;
                
                console.error(`[Error] Google API (${account.email}) returned ${status} (${parsedError.reason}):`, errText);

                // Save failed transaction for debugging
                const resHeaders: Record<string, string> = {};
                googleRes.headers.forEach((v, k) => resHeaders[k] = v);
                const reqHeaders: Record<string, string> = {};
                Object.entries(headers).forEach(([k, v]) => reqHeaders[k] = String(v));
                saveDebugHttpTransaction(requestId, GOOGLE_URL, reqHeaders, googleBody, status, resHeaders, errText);

                // Structured error info
                const errJson = parsedError.rawJson || {};
                const googleStatus = errJson.error?.status || parsedError.status || "UNKNOWN";
                const googleMessage = errJson.error?.message || parsedError.message || errText;
                const googleDetails = errJson.error?.details || [];

                attemptLogs.push({ 
                    email: account.email, 
                    status, 
                    reason: parsedError.reason,
                    google_status: googleStatus,
                    message: googleMessage,
                    details: googleDetails,
                    endpoint: GOOGLE_URL,
                    target_model: googleBody.model,
                    request_type: useCliPool ? "cli" : "sandbox"
                });

                // Check for SERVICE_DISABLED
                const isServiceDisabled = status === 403 && (
                    errText.includes("SERVICE_DISABLED") || 
                    errText.toLowerCase().includes("has not been used in project") || 
                    errText.toLowerCase().includes("disabled")
                );

                if (isServiceDisabled) {
                    const key = `${account.email}:${GOOGLE_URL}`;
                    console.log(`[Endpoint] Endpoint ${GOOGLE_URL.split('/')[2]} returned SERVICE_DISABLED for ${account.email}. Disabling it temporarily (10 mins).`);
                    disabledEndpoints.set(key, Date.now() + 10 * 60 * 1000);
                    triedEmails.push(account.email);
                    attempts--;
                    continue; 
                }

                // Check for 404 HTML / Not Found endpoint
                const isNotFoundEndpoint = status === 404 && (
                    errText.toLowerCase().includes("not found on this server") ||
                    errText.toLowerCase().includes("<title>error 404") ||
                    errText.includes("Error 404 (Not Found)")
                );

                if (isNotFoundEndpoint) {
                    const key = `${account.email}:${GOOGLE_URL}`;
                    console.log(`[Endpoint] Endpoint ${GOOGLE_URL.split('/')[2]} returned 404 Not Found. Disabling it (24 hrs).`);
                    disabledEndpoints.set(key, Date.now() + 24 * 60 * 60 * 1000);
                    attempts--;
                    continue;
                }

                // Log payload on INVALID_ARGUMENT (400)
                if (status === 400) {
                    console.error(`[Diagnostics] INVALID_ARGUMENT payload sent to Google:`, JSON.stringify(redactGooglePayload(googleBody), null, 2));
                }

                emitAccountFlash(account.email, 'error');

                if (status === 403 || status === 404) {
                    if (parsedError.isChallengeRequired) {
                        console.log(`[Auth] ${parsedError.reason} for ${account.email}, flagging pool ${useCliPool ? 'cli' : 'sandbox'} for family ${getFamilyName(openaiBody.model)}.`);
                        flagAccountChallenge(account.email, useCliPool ? 'cli' : 'sandbox', getFamilyName(openaiBody.model), { 
                            type: 'CAPTCHA', 
                            url: parsedError.validationUrl || 'https://cloud.google.com/gemini/docs/codeassist/request-license',
                            reason: parsedError.reason,
                            message: parsedError.message
                        });
                        continue;
                    } else if (parsedError.isModelUnsupported) {
                        console.log(`[Model] Unsupported model ${openaiBody.model} for ${account.email}, marking capability.`);
                        flagModelUnsupported(account.email, openaiBody.model);
                    }
                    await updateAccountUsage(account.email, false, openaiBody.model, useCliPool ? "cli" : "sandbox", clientId, status);
                    
                    return new Response(JSON.stringify({ 
                        error: { 
                            message: `Access denied: ${googleMessage}`, 
                            type: "access_denied", 
                            code: googleStatus,
                            status: googleStatus,
                            details: googleDetails,
                            endpoint: GOOGLE_URL,
                            target_model: googleBody.model,
                            request_type: useCliPool ? "cli" : "sandbox"
                        } 
                    }, null, 2), { 
                        status, 
                        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "X-Antigravity-Attempts": attempts.toString() } 
                    });
                }

               if (status === 500 || status === 503) {
                   systemicErrorCount++;
                   if (systemicErrorCount > 2) {
                       console.log(`[Systemic] Detected systemic outage (${systemicErrorCount} errors), breaking retry loop.`);
                       break;
                   }
               }

               let resetSeconds = 0;
               try {
                   const errJson = JSON.parse(errText);
                   const details = errJson.error?.details || [];
                   for (const d of details) {
                       if (d.metadata?.quotaResetDelay) resetSeconds = parseFloat(d.metadata.quotaResetDelay);
                       if (d.retryDelay) resetSeconds = parseFloat(d.retryDelay);
                   }
                   if (resetSeconds === 0 && errJson.error?.message?.includes("reset after")) {
                       const match = errJson.error.message.match(/reset after\s+([0-9\.]+)s/);
                       if (match) resetSeconds = parseFloat(match[1]);
                   }
               } catch (e) {}

                if (status === 429 && resetSeconds > 0 && resetSeconds <= config.retry.transientRetryThresholdSeconds) {
                    console.log(`[Skip] Account ${account.email} transiently limited (${resetSeconds}s), rotating...`);
                    account.consecutiveFailures = (account.consecutiveFailures || 0) + 1;
                    if (account.consecutiveFailures >= 2) {
                        await updateAccountUsage(account.email, false, openaiBody.model, useCliPool ? "cli" : "sandbox", clientId, 429);
                    }
                    triedEmails.push(account.email);
                    continue;
                }


               if (status === 400 && (errText.toLowerCase().includes("tool schema") || errText.includes("Invalid JSON payload") || errText.toLowerCase().includes("function_declarations")) && !aggressive) {
                  console.log(`[Schema] Detected tool schema error for ${account.email}, retrying with aggressive cleaning...`);
                  aggressive = true;
                  attempts--;
                  continue;
               }
               aggressive = false;

               await updateAccountUsage(account.email, false, openaiBody.model, useCliPool ? "cli" : "sandbox", clientId, status);
               
                if (status === 429) {
                    markCooldown(account.email, useCliPool ? "cli" : "sandbox", getFamilyName(openaiBody.model));
                }
               continue;
            }

             const decoder = new TextDecoder();
             const isStreaming = openaiBody.stream === true;
             
              if (isStreaming) {
                  if (!googleRes.body) {
                      return new Response(JSON.stringify({ error: { message: "No response body from upstream" } }), { 
                          status: 502,
                          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "X-Antigravity-Attempts": attempts.toString() }
                      });
                  }

                  // Save debug transaction for streaming start
                  const resHeaders: Record<string, string> = {};
                  googleRes.headers.forEach((v, k) => resHeaders[k] = v);
                  const reqHeaders: Record<string, string> = {};
                  Object.entries(headers).forEach(([k, v]) => reqHeaders[k] = String(v));
                  saveDebugHttpTransaction(requestId, GOOGLE_URL, reqHeaders, googleBody, googleRes.status, resHeaders, "[STREAMING RESPONSE STARTED]");

                  const stream = googleRes.body.pipeThrough(createOpenAIStreamTransformer(openaiBody.model, requestId, false, sessionId));

                  await updateAccountUsage(account.email, true, openaiBody.model, useCliPool ? "cli" : "sandbox", clientId);
                  return new Response(stream, {
                   headers: {
                     "Content-Type": "text/event-stream",
                     "Cache-Control": "no-cache",
                     "Connection": "keep-alive",
                     "Access-Control-Allow-Origin": "*",
                     "X-Antigravity-Attempts": attempts.toString()
                   }
                 });
               } else {
                 if (!googleRes.body) throw new Error("No response body");
                 
                 const stream = googleRes.body.pipeThrough(createOpenAIStreamTransformer(openaiBody.model, requestId, false, sessionId));
                 const reader = stream.getReader();
                
                 let fullContent = "";
                 let reasoningContent = "";
                 let aggregatedToolCalls: any[] = [];
                 let finalFinishReason = "stop";
                 let finalUsage: any = undefined;

                 let buffer = "";
                 while (true) {
                   const { done, value } = await reader.read();
                   if (done) break;
                   
                   buffer += decoder.decode(value, { stream: true });
                   const lines = buffer.split("\n");
                   buffer = lines.pop() || "";
                   
                   for (const line of lines) {
                     if (line.startsWith("data: ") && line !== "data: [DONE]") {
                       try {
                         const event = JSON.parse(line.slice(6));
                         if (event.usage) {
                             finalUsage = event.usage;
                         }
                         if (event.choices?.[0]) {
                           const choice = event.choices[0];
                           if (choice.delta?.content) fullContent += choice.delta.content;
                           if (choice.delta?.reasoning_content) reasoningContent += choice.delta.reasoning_content;
                           if (choice.delta?.tool_calls) aggregatedToolCalls.push(...choice.delta.tool_calls);
                           if (choice.finish_reason) finalFinishReason = choice.finish_reason;
                         }
                       } catch (e) {
                         console.warn("[Stream] Failed to parse non-streaming chunk:", e);
                       }
                     }
                   }
                 }

                 if (buffer.startsWith("data: ") && buffer !== "data: [DONE]") {
                     try {
                         const event = JSON.parse(buffer.slice(6));
                         if (event.usage) {
                             finalUsage = event.usage;
                         }
                         if (event.choices?.[0]) {
                             const choice = event.choices[0];
                             if (choice.delta?.content) fullContent += choice.delta.content;
                             if (choice.delta?.reasoning_content) reasoningContent += choice.delta.reasoning_content;
                             if (choice.delta?.tool_calls) aggregatedToolCalls.push(...choice.delta.tool_calls);
                             if (choice.finish_reason) finalFinishReason = choice.finish_reason;
                         }
                     } catch (e) {
                         console.warn("[Stream] Failed to parse final non-streaming chunk:", e);
                     }
                 }

                 const finalResponse = {
                    id: requestId,
                    object: "chat.completion",
                    created: Math.floor(Date.now() / 1000),
                    model: openaiBody.model,
                    choices: [{
                        index: 0,
                        message: {
                            role: "assistant",
                            content: fullContent,
                            reasoning_content: reasoningContent || undefined,
                            tool_calls: aggregatedToolCalls.length > 0 ? aggregatedToolCalls : undefined
                        },
                        finish_reason: finalFinishReason
                    }],
                    usage: finalUsage || {
                        prompt_tokens: 0,
                        completion_tokens: 0,
                        total_tokens: 0
                    }
                 };

                 if (!fullContent && aggregatedToolCalls.length === 0 && finalFinishReason !== "length") {
                     console.warn(`[Empty] Account ${account.email} returned empty response for ${openaiBody.model}, retrying with another account...`);
                     markCooldown(account.email, useCliPool ? "cli" : "sandbox", getFamilyName(openaiBody.model), "30s");
                     continue;
                 }

                 await updateAccountUsage(account.email, true, openaiBody.model, useCliPool ? "cli" : "sandbox", clientId);

                 // Save non-streaming transaction for debugging
                 const resHeaders: Record<string, string> = {};
                 googleRes.headers.forEach((v, k) => resHeaders[k] = v);
                 const reqHeaders: Record<string, string> = {};
                 Object.entries(headers).forEach(([k, v]) => reqHeaders[k] = String(v));
                 
                 const mockGoogleResponse = {
                     candidates: [{
                         content: {
                             parts: [
                                 ...(reasoningContent ? [{ text: reasoningContent, thought: true }] : []),
                                 ...(fullContent ? [{ text: fullContent }] : []),
                                 ...aggregatedToolCalls.map(tc => ({
                                     functionCall: {
                                         name: tc.function.name,
                                         args: JSON.parse(tc.function.arguments || "{}")
                                     }
                                 }))
                             ]
                         },
                         finishReason: finalFinishReason === "stop" ? "STOP" : (finalFinishReason === "length" ? "MAX_TOKENS" : finalFinishReason)
                     }],
                     usageMetadata: finalUsage ? {
                         promptTokenCount: finalUsage.prompt_tokens,
                         candidatesTokenCount: finalUsage.completion_tokens,
                         totalTokenCount: finalUsage.total_tokens
                     } : undefined
                 };
                 
                 saveDebugHttpTransaction(requestId, GOOGLE_URL, reqHeaders, googleBody, googleRes.status, resHeaders, JSON.stringify(mockGoogleResponse));

                 return new Response(JSON.stringify(finalResponse), { 
                     headers: { 
                         "Content-Type": "application/json", 
                         "Access-Control-Allow-Origin": "*",
                         "X-Antigravity-Attempts": attempts.toString()
                     } 
                 });
              }
            } catch (e: any) {
             if (e.name === 'AbortError') {
                 console.error(`[Timeout] Request timed out for ${account.email} after ${timeoutMs}ms`);
                 account.healthScore = Math.max(config.scoring.healthRange.min, account.healthScore - 5);
             } else {
                 console.error(`Proxy error for ${account.email}:`, e);
             }
             await updateAccountUsage(account.email, false, openaiBody.model, useCliPool ? "cli" : "sandbox", clientId);
             attemptLogs.push({ email: account.email || 'unknown', status: 500, reason: e.message });
             if (attempts < MAX_ATTEMPTS) continue;
             return new Response(JSON.stringify({ error: { message: `Proxy exception: ${e.message}` } }), { 
                 status: 500, 
                 headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "X-Antigravity-Attempts": attempts.toString() } 
             });
           }
      }

      const lastAttempt = attemptLogs[attemptLogs.length - 1];
      const status = lastAttempt ? lastAttempt.status : 502;
      
      return new Response(JSON.stringify({ 
        error: { 
            message: lastAttempt ? `Upstream error: ${lastAttempt.message}` : `All accounts failed or are exhausted for this model.`,
            type: "upstream_error",
            code: lastAttempt ? (lastAttempt.google_status || lastAttempt.status.toString()) : "all_accounts_failed",
            status: lastAttempt ? lastAttempt.google_status : undefined,
            details: lastAttempt ? lastAttempt.details : undefined,
            endpoint: lastAttempt ? lastAttempt.endpoint : undefined,
            target_model: lastAttempt ? lastAttempt.target_model : undefined,
            request_type: lastAttempt ? lastAttempt.request_type : undefined,
            attempts: attemptLogs
        } 
      }, null, 2), {
          status: status,
          headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
              "X-Antigravity-Attempts": attempts.toString()
          }
      });
    }

    if (url.pathname === "/api/sse") {
        let onUpdate: (data: any) => void;
        let onFlash: (data: { email: string, status: 'success' | 'error' }) => void;
        let onLog: (msg: string) => void;
        let onCooldown: (data: any) => void;

        const stream = new ReadableStream({
            start(controller) {
                const encoder = new TextEncoder();
                
                const send = (event: string, data: any) => {
                    try {
                        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
                    } catch (e) {
                    }
                };

                send("init", {
                    version: APP_VERSION,
                    accounts: getAccounts(),
                    strategy: getStrategy(),
                    supportedModels: Array.from(supportedModelsCache.values()).map(e => e.metadata.primaryAlias).sort(),
                    cooldowns: getCooldowns(),
                    logs: logBuffer,
                    headroomEnabled: getProxyConfig().features?.headroomCompression !== false
                });

                onUpdate = (data: any) => send("update", { ...data, supportedModels: Array.from(supportedModelsCache.values()).map(e => e.metadata.primaryAlias).sort() });
                onFlash = (data: { email: string, status: 'success' | 'error' }) => send("flash", data);
                onLog = (msg: string) => send("log", { message: msg });
                onCooldown = (data: any) => send("cooldown", data);

                eventBus.on("update", onUpdate);
                eventBus.on("flash", onFlash);
                eventBus.on("log", onLog);
                eventBus.on("cooldown", onCooldown);
            },
            cancel() {
                if (onUpdate) eventBus.off("update", onUpdate);
                if (onFlash) eventBus.off("flash", onFlash);
                if (onLog) eventBus.off("log", onLog);
                if (onCooldown) eventBus.off("cooldown", onCooldown);
            }
        });

        return new Response(stream, {
            headers: {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "Access-Control-Allow-Origin": "*"
            }
        });
    }

    if (url.pathname === "/api/status") {
         return new Response(JSON.stringify({
             version: APP_VERSION,
             accounts: getAccounts(),
             strategy: getStrategy(),
             supportedModels: Array.from(supportedModelsCache.values()).map(e => e.metadata.primaryAlias).sort()
         }), { headers: { "Content-Type": "application/json" } });
     }

    if (url.pathname === "/api/strategy" && req.method === "POST") {
        const body = await req.json() as any;
        if (body.strategy) {
             setStrategy(body.strategy as SelectionStrategy);
             await updateProxyConfig({ rotation: { ...getProxyConfig().rotation, strategy: body.strategy } });
             return new Response("OK", { status: 200 });
        }
        return new Response("Missing strategy", { status: 400 });
    }

    if (url.pathname === "/api/config" && req.method === "GET") {
        return new Response(JSON.stringify(getProxyConfig()), { 
            headers: { 
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*"
            } 
        });
    }

    if (url.pathname === "/api/config" && req.method === "POST") {
        const body = await req.json() as any;
        try {
            const updated = await updateProxyConfig(body);
            return new Response(JSON.stringify(updated), { 
                headers: { 
                    "Content-Type": "application/json",
                    "Access-Control-Allow-Origin": "*"
                } 
            });
        } catch (e: any) {
            return new Response(JSON.stringify({ error: e.message }), { 
                status: 400,
                headers: { 
                    "Content-Type": "application/json",
                    "Access-Control-Allow-Origin": "*"
                }
            });
        }
    }

    if (url.pathname === "/api/headroom/toggle" && req.method === "POST") {
        const currentConfig = getProxyConfig();
        const newState = !currentConfig.features?.headroomCompression;
        await updateProxyConfig({
            features: {
                ...currentConfig.features,
                headroomCompression: newState
            }
        });
        console.log(`[Headroom] Toggle: Compression is now ${newState ? 'ENABLED' : 'DISABLED'}`);
        eventBus.emit("update", { headroomEnabled: newState });
        return new Response(JSON.stringify({ enabled: newState }), {
            headers: { 
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*"
            }
        });
    }

    if (url.pathname === "/api/accounts/reset-all" && req.method === "POST") {
        const accounts = getAccounts();
        for (const acc of accounts) {
            acc.healthScore = 100;
            acc.consecutiveFailures = 0;
            acc.cooldowns = {};
            acc.modelScores = {};
            acc.history = [];
            acc.quota = [];
            delete acc.challenge;
        }
        
        await resetAllCooldowns();
        
        await saveAccounts(accounts);
        console.log(`[Manager] Reset state for all ${accounts.length} accounts via API`);
        return new Response("OK", { status: 200 });
    }

    if (url.pathname.startsWith("/api/accounts/") && req.method === "DELETE") {
        const email = url.pathname.replace("/api/accounts/", "");
        if (email) {
            await removeAccount(email);
            return new Response("OK", { status: 200 });
        }
        return new Response("Bad Request", { status: 400 });
    }

    if (url.pathname.startsWith("/api/accounts/") && url.pathname.endsWith("/reset") && req.method === "POST") {
        const email = url.pathname.split("/")[3];
        await resetAccount(email);
        return new Response("OK", { status: 200 });
    }

    if (url.pathname.startsWith("/api/accounts/") && url.pathname.endsWith("/project/rediscover") && req.method === "POST") {
        const email = url.pathname.split("/")[3];
        const accounts = getAccounts();
        const account = accounts.find(a => a.email === email);
        if (account && account.accessToken) {
            try {
                const newProjectId = await getProjectId(account.accessToken);
                if (newProjectId) {
                    await updateAccountProject(email, newProjectId);
                    return new Response(JSON.stringify({ projectId: newProjectId }), { status: 200 });
                }
                return new Response("No project found via discovery", { status: 404 });
            } catch (e: any) {
                return new Response(e.message, { status: 500 });
            }
        }
        return new Response("Account not found or no token", { status: 400 });
    }

    if (url.pathname.startsWith("/api/accounts/") && url.pathname.endsWith("/project") && req.method === "POST") {
        const email = url.pathname.split("/")[3];
        const body = await req.json() as any;
        if (body.projectId) {
            await updateAccountProject(email, body.projectId);
            return new Response("OK", { status: 200 });
        }
        return new Response("Missing projectId", { status: 400 });
    }

    if (url.pathname.startsWith("/api/accounts/") && url.pathname.endsWith("/cooldown") && req.method === "POST") {
        const email = url.pathname.split("/")[3];
        const body = await req.json() as any;
        const pool = body.pool || 'cli';
        markCooldown(email, pool as any, "3600s");
        return new Response("OK", { status: 200 });
    }

    if (url.pathname === "/oauth-callback") {
      const code = url.searchParams.get("code");
      if (!code) return new Response("Missing code", { status: 400 });

      try {
          const tokenRes = await exchangeCode(code);
          const email = await getUserEmail(tokenRes.access_token);
          const projectId = await getProjectId(tokenRes.access_token);

          const newAccount: AntigravityAccount = {
            email,
            refreshToken: tokenRes.refresh_token!,
            accessToken: tokenRes.access_token,
            expiresAt: Date.now() + (tokenRes.expires_in * 1000),
            projectId,
            healthScore: 100,
            lastUsed: 0,
            tokenUsage: 0
          };

          if (!newAccount.refreshToken) {
              return new Response("No refresh token received. Revoke access and try again.", { status: 400 });
          }

          if (newAccount.projectId) {
              const quota = await fetchQuota(newAccount);
              if (quota) {
                  newAccount.quota = quota;
              }
          }

          await addAccount(newAccount);
          
          return Response.redirect(`http://localhost:3000/frontend/index.html`);
      } catch (e) {
          return new Response(`Auth error: ${e}`, { status: 500 });
      }
    }

    if (url.pathname.startsWith("/frontend/")) {
        const path = url.pathname.replace("/frontend/", "");
        try {
            const file = Bun.file(`${import.meta.dir}/frontend/${path}`);
            return new Response(file);
        } catch {
            return new Response("Not Found", { status: 404 });
        }
    }
    
    if (url.pathname === "/") {
        return Response.redirect("/frontend/index.html");
    }

    return new Response("Not Found", { status: 404 });
  }
});

console.log("Antigravity Proxy running on http://127.0.0.1:3000");
