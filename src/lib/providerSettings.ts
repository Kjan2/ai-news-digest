import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { EffectiveProviderConfig, ProviderConfig, RuntimeEnv, StoredUserProviderSettingsRecord } from "./types.js";
import type { Repository } from "./db/repository.js";

const providerConfigSchema = z.object({
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  model: z.string().min(1)
});

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function resolveCurrentUserId(value: string | null | undefined): string | null {
  const userId = value?.trim();
  return userId ? userId : null;
}

export function normalizeProviderConfig(input: ProviderConfig): ProviderConfig {
  return {
    baseUrl: normalizeBaseUrl(input.baseUrl),
    apiKey: input.apiKey.trim(),
    model: input.model.trim()
  };
}

export function maskApiKeyLast4(apiKey: string): string {
  const trimmed = apiKey.trim();
  return trimmed.length >= 4 ? trimmed.slice(-4) : trimmed;
}

export function encryptProviderConfig(input: ProviderConfig, secret: string): string {
  const normalized = providerConfigSchema.parse(normalizeProviderConfig(input));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const plaintext = Buffer.from(JSON.stringify(normalized), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptProviderConfig(value: string, secret: string): ProviderConfig {
  const [ivRaw, tagRaw, ciphertextRaw] = value.split(".");
  if (!ivRaw || !tagRaw || !ciphertextRaw) {
    throw new Error("Stored provider settings are invalid.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(secret),
    Buffer.from(ivRaw, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextRaw, "base64url")),
    decipher.final()
  ]);
  return providerConfigSchema.parse(JSON.parse(plaintext.toString("utf8")));
}

export function providerConfigFromEnv(env: RuntimeEnv): ProviderConfig | null {
  if (!env.llmBaseUrl || !env.llmApiKey || !env.llmModel) {
    return null;
  }

  return {
    baseUrl: normalizeBaseUrl(env.llmBaseUrl),
    apiKey: env.llmApiKey,
    model: env.llmModel
  };
}

export function readStoredUserProviderConfig(
  settings: StoredUserProviderSettingsRecord | null,
  secret: string | null
): ProviderConfig | null {
  if (!settings || !secret) {
    return null;
  }

  return decryptProviderConfig(settings.encryptedPayload, secret);
}

export function resolveEffectiveProviderConfig(options: {
  env: RuntimeEnv;
  repo: Repository;
  currentUserId: string | null;
}): EffectiveProviderConfig {
  const globalConfig = providerConfigFromEnv(options.env);
  if (!options.currentUserId || !options.env.userProviderSettingsSecret) {
    return {
      currentUserId: options.currentUserId,
      providerConfig: globalConfig,
      source: "global",
      previewOnly: false,
      userSettings: null
    };
  }

  const stored = options.repo.getStoredUserProviderSettings(options.currentUserId);
  if (!stored) {
    return {
      currentUserId: options.currentUserId,
      providerConfig: globalConfig,
      source: "global",
      previewOnly: false,
      userSettings: null
    };
  }

  return {
    currentUserId: options.currentUserId,
    providerConfig: decryptProviderConfig(stored.encryptedPayload, options.env.userProviderSettingsSecret),
    source: "user",
    previewOnly: true,
    userSettings: stored
  };
}
