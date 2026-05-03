import type { DigestRecord, RuntimeEnv } from "../types.js";
import { truncateText } from "../utils/text.js";

function buildTelegramMessage(appBaseUrl: string, digest: DigestRecord): string {
  const label = digest.digestKind === "weekly" ? "weekly AI digest" : "AI digest";
  const href = digest.digestKind === "weekly"
    ? `${appBaseUrl}/digests/weekly/${digest.digestDate}`
    : `${appBaseUrl}/digest/${digest.digestDate}`;
  const lines = [
    `${label} for ${digest.digestDate}`,
    ""
  ];

  for (const entry of digest.entries.slice(0, 5)) {
    lines.push(`${entry.rank}. ${entry.title}`);
    lines.push(truncateText(entry.shortSummary, 180));
    lines.push(href);
    lines.push("");
  }

  return truncateText(lines.join("\n"), 3800);
}

export async function sendTelegramDigest(env: RuntimeEnv, digest: DigestRecord): Promise<boolean> {
  if (!env.telegramBotToken || !env.telegramChatId) {
    return false;
  }

  const response = await fetch(`https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      chat_id: env.telegramChatId,
      text: buildTelegramMessage(env.appBaseUrl, digest),
      disable_web_page_preview: true
    }),
    signal: AbortSignal.timeout(15000)
  });

  return response.ok;
}
