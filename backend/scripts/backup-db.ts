import "dotenv/config";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { PrismaClient } from "@prisma/client";

type BackupFormat = "auto" | "pg_dump" | "json";

type CliOptions = {
  format: BackupFormat;
  outDir: string;
  keep: number;
  help: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  let format: BackupFormat = "auto";
  let outDir = path.resolve(process.cwd(), "backups");
  const defaultKeep = Number(process.env.BACKUP_RETENTION_COUNT ?? 10);
  let keep = Number.isFinite(defaultKeep) && defaultKeep >= 0 ? defaultKeep : 10;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length);
      if (value !== "auto" && value !== "pg_dump" && value !== "json") {
        throw new Error(`Invalid --format value "${value}". Expected auto, pg_dump, or json.`);
      }
      format = value;
    } else if (arg.startsWith("--out-dir=")) {
      outDir = path.resolve(process.cwd(), arg.slice("--out-dir=".length));
    } else if (arg.startsWith("--keep=")) {
      const parsed = Number(arg.slice("--keep=".length));
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`Invalid --keep value "${arg.slice("--keep=".length)}". Expected a non-negative integer.`);
      }
      keep = parsed;
    } else {
      throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
    }
  }

  return { format, outDir, keep, help };
}

function printUsage() {
  console.log(
    [
      "Usage: npm run db:backup -- [options]",
      "",
      "Options:",
      "  --format=auto|pg_dump|json   Backup method (default: auto; uses pg_dump if installed, else Prisma JSON snapshot)",
      "  --out-dir=<path>             Output directory (default: ./backups)",
      "  --keep=<number>              Number of recent backup files to retain; 0 disables pruning (default: 10)",
      "  -h, --help                   Show this help message",
    ].join("\n"),
  );
}

function resolveDatabaseUrl(): string {
  const url = process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("Neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set.");
  }
  return url;
}

function formatTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function hasPgDump(): boolean {
  const probe = spawnSync("pg_dump", ["--version"], { stdio: "ignore" });
  return probe.status === 0;
}

function runPgDump(databaseUrl: string, targetFile: string): void {
  const tempFile = `${targetFile}.tmp`;
  const result = spawnSync(
    "pg_dump",
    [`--dbname=${databaseUrl}`, "--format=custom", "--no-owner", "--no-acl", `--file=${tempFile}`],
    { stdio: "inherit" },
  );

  if (result.error) {
    fs.rmSync(tempFile, { force: true });
    throw result.error;
  }
  if (result.status !== 0) {
    fs.rmSync(tempFile, { force: true });
    throw new Error(`pg_dump exited with code ${result.status ?? "unknown"}`);
  }

  fs.renameSync(tempFile, targetFile);
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function serializeValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Buffer.isBuffer(value)) {
    return { __type: "Buffer", base64: value.toString("base64") };
  }
  return value;
}

async function runPrismaJsonBackup(databaseUrl: string, targetFile: string): Promise<Record<string, number>> {
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });

  const tempFile = `${targetFile}.tmp`;
  try {
    const snapshot = await prisma.$transaction(
      async (tx) => {
        const tableRows = await tx.$queryRaw<Array<{ tablename: string }>>`
          SELECT tablename
          FROM pg_tables
          WHERE schemaname = 'public'
          ORDER BY tablename ASC
        `;

        const tables: Record<string, unknown[]> = {};
        const rowCounts: Record<string, number> = {};

        for (const { tablename } of tableRows) {
          const rows = await tx.$queryRawUnsafe<unknown[]>(
            `SELECT * FROM "public".${quoteIdentifier(tablename)}`,
          );
          tables[tablename] = rows;
          rowCounts[tablename] = rows.length;
        }

        return {
          createdAt: new Date().toISOString(),
          format: "seijaku-prisma-json-v1",
          rowCounts,
          tables,
        };
      },
      { isolationLevel: "RepeatableRead", timeout: 120_000 },
    );

    const jsonString = JSON.stringify(snapshot, (_key, value) => serializeValue(value), 2);
    await pipeline(
      Readable.from([jsonString]),
      createGzip({ level: 9 }),
      fs.createWriteStream(tempFile),
    );
    fs.renameSync(tempFile, targetFile);
    return snapshot.rowCounts;
  } catch (error) {
    fs.rmSync(tempFile, { force: true });
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

function pruneOldBackups(outDir: string, keep: number): number {
  if (keep <= 0) return 0;

  const entries = fs
    .readdirSync(outDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.startsWith("seijaku-backup-") &&
        (entry.name.endsWith(".dump") || entry.name.endsWith(".json.gz")),
    )
    .map((entry) => {
      const fullPath = path.join(outDir, entry.name);
      return {
        fullPath,
        mtimeMs: fs.statSync(fullPath).mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  const toDelete = entries.slice(keep);
  for (const file of toDelete) {
    fs.rmSync(file.fullPath, { force: true });
  }
  return toDelete.length;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const databaseUrl = resolveDatabaseUrl();
  fs.mkdirSync(options.outDir, { recursive: true });

  const timestamp = formatTimestamp(new Date());
  const usePgDump = options.format === "pg_dump" || (options.format === "auto" && hasPgDump());

  if (options.format === "pg_dump" && !hasPgDump()) {
    throw new Error("pg_dump was requested (--format=pg_dump) but was not found on PATH.");
  }

  let outputFile: string;
  if (usePgDump) {
    outputFile = path.join(options.outDir, `seijaku-backup-${timestamp}.dump`);
    console.log(`[db:backup] Running pg_dump -> ${outputFile}`);
    runPgDump(databaseUrl, outputFile);
  } else {
    outputFile = path.join(options.outDir, `seijaku-backup-${timestamp}.json.gz`);
    console.log(`[db:backup] Creating gzipped JSON snapshot -> ${outputFile}`);
    const counts = await runPrismaJsonBackup(databaseUrl, outputFile);
    const totalRows = Object.values(counts).reduce((sum, n) => sum + n, 0);
    console.log(`[db:backup] Exported ${Object.keys(counts).length} tables (${totalRows} total rows).`);
  }

  const sizeKb = (fs.statSync(outputFile).size / 1024).toFixed(1);
  const pruned = pruneOldBackups(options.outDir, options.keep);
  console.log(`[db:backup] Done (${sizeKb} KB). Pruned ${pruned} older backup(s).`);
}

main().catch((error) => {
  console.error("[db:backup] Backup failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
