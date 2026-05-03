import path from "node:path";
import process from "node:process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import type { RuntimeEnv } from "../types.js";

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  APP_BASE_URL: z.string().url().default("http://127.0.0.1:3000"),
  DIGEST_TIMEZONE: z.string().min(1).default("Europe/Moscow"),
  DB_PATH: z.string().min(1).default("./data/ai-news-digest.sqlite"),
  DIGEST_SIZE: z.coerce.number().int().positive().max(25).default(8),
  WEEKLY_DIGEST_SIZE: z.coerce.number().int().positive().max(50).default(15),
  LLM_BASE_URL: z.string().url().optional().or(z.literal("")),
  LLM_API_KEY: z.string().optional().or(z.literal("")),
  LLM_MODEL: z.string().optional().or(z.literal("")),
  USER_PROVIDER_SETTINGS_SECRET: z.string().optional().or(z.literal("")),
  TELEGRAM_BOT_TOKEN: z.string().optional().or(z.literal("")),
  TELEGRAM_CHAT_ID: z.string().optional().or(z.literal(""))
});

function toNullable(value: string | undefined): string | null {
  return value && value.trim() ? value.trim() : null;
}

function parseEnvFile(contents: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }

  return result;
}

function loadProcessEnvWithDotenv(): NodeJS.ProcessEnv {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) {
    return process.env;
  }

  const fromFile = parseEnvFile(readFileSync(envPath, "utf8"));
  return {
    ...fromFile,
    ...process.env
  };
}

export function loadEnv(): RuntimeEnv {
  const parsed = envSchema.parse(loadProcessEnvWithDotenv());
  const dbPath = path.resolve(process.cwd(), parsed.DB_PATH);
  const dataDir = path.dirname(dbPath);
  const backupDir = path.join(dataDir, "backups");
  const lockPath = path.join(dataDir, "digest.lock");

  mkdirSync(dataDir, { recursive: true });
  mkdirSync(backupDir, { recursive: true });

  return {
    port: parsed.PORT,
    appBaseUrl: parsed.APP_BASE_URL,
    digestTimezone: parsed.DIGEST_TIMEZONE,
    dbPath,
    dataDir,
    backupDir,
    lockPath,
    digestSize: parsed.DIGEST_SIZE,
    weeklyDigestSize: parsed.WEEKLY_DIGEST_SIZE,
    llmBaseUrl: toNullable(parsed.LLM_BASE_URL),
    llmApiKey: toNullable(parsed.LLM_API_KEY),
    llmModel: toNullable(parsed.LLM_MODEL),
    userProviderSettingsSecret: toNullable(parsed.USER_PROVIDER_SETTINGS_SECRET),
    telegramBotToken: toNullable(parsed.TELEGRAM_BOT_TOKEN),
    telegramChatId: toNullable(parsed.TELEGRAM_CHAT_ID)
  };
}
