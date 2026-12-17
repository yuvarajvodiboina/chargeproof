const SQLITE_EXPERIMENTAL_WARNING_REGEX = /SQLite is an experimental feature/i;

let filterInstalled = false;

export function isSqliteExperimentalWarning(
  warning: string | Error,
  typeOrOptions?: string | NodeJS.EmitWarningOptions,
): boolean {
  const message = typeof warning === "string" ? warning : warning.message;
  if (!SQLITE_EXPERIMENTAL_WARNING_REGEX.test(message)) {
    return false;
  }

  let warningType: string | undefined;
  if (typeof typeOrOptions === "string") {
    warningType = typeOrOptions;
  } else if (typeOrOptions && typeof typeOrOptions === "object") {
    warningType = typeOrOptions.type;
  } else if (warning instanceof Error) {
    warningType = warning.name;
  }

  return warningType === "ExperimentalWarning";
}

/**
 * Suppresses ONLY Node's built-in `ExperimentalWarning: SQLite is an experimental feature`
 * warning before importing `node:sqlite`. All other warnings (including other
 * ExperimentalWarnings and DeprecationWarnings) pass through untouched.
 */
export function installSqliteWarningFilter(): void {
  if (filterInstalled) {
    return;
  }
  filterInstalled = true;

  const originalEmitWarning = process.emitWarning.bind(process);

  const filteredEmitWarning: typeof process.emitWarning = (
    warning: string | Error,
    ...rest: unknown[]
  ) => {
    const typeOrOptions = rest[0] as string | NodeJS.EmitWarningOptions | undefined;
    if (isSqliteExperimentalWarning(warning, typeOrOptions)) {
      return;
    }
    return (originalEmitWarning as (...args: unknown[]) => void)(warning, ...rest);
  };

  process.emitWarning = filteredEmitWarning;
}
