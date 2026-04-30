import { createRuntime } from "../lib/runtime.js";

interface InspectPayload {
  digest: unknown;
  jobs: unknown;
  sources: unknown;
}

function parseArgs(argv: string[]): { date: string | null; json: boolean } {
  let date: string | null = null;
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--json") {
      json = true;
      continue;
    }
    if (current === "--date" && argv[index + 1]) {
      date = argv[index + 1];
      index += 1;
    }
  }

  return { date, json };
}

function renderText(payload: InspectPayload): string {
  return [
    "Latest digest snapshot",
    JSON.stringify(payload.digest, null, 2),
    "",
    "Recent job runs",
    JSON.stringify(payload.jobs, null, 2),
    "",
    "Configured sources",
    JSON.stringify(payload.sources, null, 2)
  ].join("\n");
}

async function main(): Promise<void> {
  const runtime = createRuntime();
  try {
    const args = parseArgs(process.argv.slice(2));
    const digest = args.date
      ? runtime.repo.getDigestByDate(args.date)
      : runtime.repo.getLatestDigest();
    const jobs = runtime.db
      .prepare(`
        SELECT id, started_at, finished_at, status, summary, error_text, created_count
        FROM job_runs
        ORDER BY id DESC
        LIMIT 5
      `)
      .all();
    const payload = {
      digest,
      jobs,
      sources: runtime.repo.listSources()
    };

    console.log(args.json ? JSON.stringify(payload, null, 2) : renderText(payload));
  } finally {
    runtime.db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
