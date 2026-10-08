import { appendFileSync, mkdirSync } from "fs";
import { join } from "path";

/**
 * Pretty & Safe Logger Utility for Antigravity Proxy
 * Saves logs to logs/proxy.log and truncates string fields longer than 150 chars.
 */

const LOG_DIR = join(process.cwd(), "logs");
const LOG_FILE = join(LOG_DIR, "proxy.log");

export function appendLogToFile(line: string) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(LOG_FILE, line + "\n", "utf-8");
  } catch (e) {
    // Ignore file write errors
  }
}

export interface LogOptions {
  maxStringLength?: number;
  depth?: number;
}

/**
 * Recursively truncates any string field in an object/array to `maxLen` characters.
 */
export function sanitizeForLogging<T>(obj: T, maxLen: number = 150, currentDepth: number = 0): T {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (typeof obj === 'string') {
    if (obj.length > maxLen) {
      return `${obj.slice(0, maxLen)}... [truncated ${obj.length - maxLen} chars]` as unknown as T;
    }
    return obj;
  }

  if (typeof obj === 'number' || typeof obj === 'boolean' || typeof obj === 'symbol') {
    return obj;
  }

  if (currentDepth > 10) {
    return '[Max Depth Reached]' as unknown as T;
  }

  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeForLogging(item, maxLen, currentDepth + 1)) as unknown as T;
  }

  if (typeof obj === 'object') {
    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = sanitizeForLogging(value, maxLen, currentDepth + 1);
    }
    return result as T;
  }

  return String(obj) as unknown as T;
}

/**
 * Pretty-formats an object/data structure into clean, readable JSON
 * with string values capped at maxLen (default 150 chars).
 */
export function formatPretty(data: any, maxLen: number = 150): string {
  const sanitized = sanitizeForLogging(data, maxLen);
  try {
    return JSON.stringify(sanitized, null, 2);
  } catch (e) {
    return String(sanitized);
  }
}

/**
 * Logs exact raw upstream data formatted pretty with 150-char string truncation.
 */
export function logPretty(tag: string, message: string, data?: any, maxLen: number = 150) {
  const timestamp = new Date().toISOString();
  const header = `[${timestamp}] [${tag}] ${message}`;
  const fullLog = data !== undefined ? `${header}:\n${formatPretty(data, maxLen)}` : header;
  console.log(fullLog);
  appendLogToFile(fullLog);
}

/**
 * Logs errors cleanly to console and logs/proxy.log file.
 */
export function logPrettyError(tag: string, message: string, error?: any, maxLen: number = 150) {
  const timestamp = new Date().toISOString();
  const header = `[${timestamp}] [ERROR] [${tag}] ${message}`;
  const errObj = error !== undefined 
    ? (error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error)
    : undefined;
  const fullLog = errObj !== undefined ? `${header}:\n${formatPretty(errObj, maxLen)}` : header;
  console.error(fullLog);
  appendLogToFile(fullLog);
}
