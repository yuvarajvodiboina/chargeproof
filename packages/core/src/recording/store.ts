import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactRecording } from "./redact.js";
import { parseRecording, type RecordingV1 } from "./schema.js";

export function resolveRecordingPath(
  recordingsDir: string,
  scenarioOrFile: string,
): string {
  if (path.isAbsolute(scenarioOrFile)) {
    return scenarioOrFile;
  }
  const fileName = scenarioOrFile.endsWith(".json")
    ? scenarioOrFile
    : `${scenarioOrFile}.json`;
  return path.resolve(recordingsDir, fileName);
}

/**
 * Writes an already-redacted and validated RecordingV1 JSON file to disk without re-redacting.
 */
export function writeValidatedRecording(
  recordingsDir: string,
  safeRecording: RecordingV1,
  fileNameOverride?: string,
): string {
  const targetPath = resolveRecordingPath(
    recordingsDir,
    fileNameOverride ?? safeRecording.scenario,
  );
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, `${JSON.stringify(safeRecording, null, 2)}\n`, "utf8");
  return targetPath;
}

/**
 * Redacts, validates, and writes a RecordingV1 JSON file to disk.
 */
export function saveRecording(
  recordingsDir: string,
  recording: RecordingV1,
  fileNameOverride?: string,
): string {
  const safeRecording = redactRecording(recording);
  return writeValidatedRecording(recordingsDir, safeRecording, fileNameOverride);
}

/**
 * Loads and validates a RecordingV1 JSON file from disk.
 */
export function loadRecording(
  recordingsDir: string,
  scenarioOrFile: string,
): RecordingV1 {
  const targetPath = resolveRecordingPath(recordingsDir, scenarioOrFile);
  let rawText: string;
  try {
    rawText = readFileSync(targetPath, "utf8");
  } catch (error) {
    throw new Error(
      `Failed to read recording at "${targetPath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `Invalid JSON in recording "${targetPath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return parseRecording(parsed);
}
