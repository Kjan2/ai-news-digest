import type { SummaryAttemptDiagnostics, SummaryDiagnostics } from "../types.js";

function compactIssue(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export function formatAttemptDiagnostics(attempts: SummaryAttemptDiagnostics[] | undefined): string {
  if (!attempts || attempts.length === 0) {
    return "attempts=none";
  }

  return attempts
    .map((attempt) => {
      const parts: string[] = [attempt.stage];
      if (attempt.parseStatus) {
        parts.push(`parse=${attempt.parseStatus}`);
      }
      if (attempt.recoveryKind) {
        parts.push(`recovery=${attempt.recoveryKind}`);
      }
      if (attempt.qualityIssues?.length) {
        parts.push(`issues=${attempt.qualityIssues.map(compactIssue).join("|")}`);
      }
      if (attempt.providerFailureKind) {
        parts.push(`provider=${attempt.providerFailureKind}`);
      }
      if (attempt.httpStatus) {
        parts.push(`status=${attempt.httpStatus}`);
      }
      if (attempt.providerErrorCode) {
        parts.push(`code=${attempt.providerErrorCode}`);
      }
      if (attempt.modelCapability) {
        parts.push(`capability=${attempt.modelCapability}`);
      }
      if (attempt.modelCapabilityReason) {
        parts.push(`capability_reason=${compactIssue(attempt.modelCapabilityReason)}`);
      }
      if (attempt.responseFormatKind) {
        parts.push(`response_format=${attempt.responseFormatKind}`);
      }
      if (attempt.retriedWithoutResponseFormat) {
        parts.push("retried_without_response_format=true");
      }
      if (attempt.rateLimitRetryCount) {
        parts.push(`rate_limit_retries=${attempt.rateLimitRetryCount}`);
      }
      return parts.join(" ");
    })
    .join("; ");
}

export function logFallbackSummaryDiagnostics(context: {
  scope: "digest" | "article";
  rank?: number;
  title: string;
  url: string;
  diagnostics: SummaryDiagnostics;
}): void {
  if (context.diagnostics.source !== "fallback") {
    return;
  }

  const rankText = context.rank === undefined ? "" : ` rank=${context.rank}`;
  console.warn(
    `[summary-fallback] scope=${context.scope}${rankText} reason=${context.diagnostics.fallbackReason ?? "unknown"} title=${JSON.stringify(context.title)} url=${context.url} ${formatAttemptDiagnostics(context.diagnostics.attempts)}`
  );
}

export function logDigestDiagnosticsSummary(diagnostics: SummaryDiagnostics[]): void {
  const modelCount = diagnostics.filter((diagnostic) => diagnostic.source === "model").length;
  const fallbackReasons = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.source !== "fallback") {
      continue;
    }
    const reason = diagnostic.fallbackReason ?? "unknown";
    fallbackReasons.set(reason, (fallbackReasons.get(reason) ?? 0) + 1);
  }

  const fallbackCount = [...fallbackReasons.values()].reduce((sum, count) => sum + count, 0);
  const groupedReasons = [...fallbackReasons.entries()]
    .map(([reason, count]) => `${reason}:${count}`)
    .join(",");
  console.info(
    `[digest-summary] model_count=${modelCount} fallback_count=${fallbackCount} fallback_reasons=${groupedReasons || "none"}`
  );
}
