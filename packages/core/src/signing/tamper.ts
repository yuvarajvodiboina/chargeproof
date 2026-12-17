function rotateAsciiAlnum(char: string): string | null {
  const code = char.charCodeAt(0);
  if (code >= 48 && code <= 57) {
    return code === 57 ? "0" : String.fromCharCode(code + 1);
  }
  if (code >= 65 && code <= 90) {
    return code === 90 ? "A" : String.fromCharCode(code + 1);
  }
  if (code >= 97 && code <= 122) {
    return code === 122 ? "a" : String.fromCharCode(code + 1);
  }
  return null;
}

/**
 * Mutates exactly 1 UTF-8 byte inside a JSON string value while preserving valid JSON syntax
 * and exact byte length. This ensures a handler that skips signature verification will still
 * parse the JSON cleanly instead of accidentally returning 400 from a JSON syntax error.
 */
export function mutateJsonBodySingleByte(rawBody: string): string {
  let isValidJson = false;
  try {
    JSON.parse(rawBody);
    isValidJson = true;
  } catch {
    isValidJson = false;
  }

  let inString = false;
  let escaped = false;
  let expectValue = false;
  let skipUnicodeDigits = 0;
  let targetIndex = -1;
  let replacementChar = "";

  for (let i = 0; i < rawBody.length; i++) {
    const ch = rawBody[i]!;

    if (inString) {
      if (escaped) {
        escaped = false;
        if (ch === "u") {
          skipUnicodeDigits = 4;
        }
        continue;
      }

      if (ch === "\\") {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;
        continue;
      }

      if (skipUnicodeDigits > 0) {
        skipUnicodeDigits--;
        continue;
      }

      if (expectValue) {
        const rotated = rotateAsciiAlnum(ch);
        if (rotated !== null) {
          targetIndex = i;
          replacementChar = rotated;
          break;
        }
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === ":") {
      expectValue = true;
    } else if (ch === "," || ch === "}" || ch === "]") {
      expectValue = false;
    }
  }

  if (targetIndex === -1) {
    throw new Error(
      "Could not find a safe ASCII alphanumeric byte inside a JSON string value to tamper.",
    );
  }

  const mutated =
    rawBody.slice(0, targetIndex) + replacementChar + rawBody.slice(targetIndex + 1);

  if (mutated === rawBody) {
    throw new Error("Tamper mutation did not modify the payload.");
  }

  if (Buffer.byteLength(mutated, "utf8") !== Buffer.byteLength(rawBody, "utf8")) {
    throw new Error("Tamper mutation changed UTF-8 byte length unexpectedly.");
  }

  if (isValidJson) {
    try {
      JSON.parse(mutated);
    } catch (error) {
      throw new Error(
        `Tamper mutation produced invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return mutated;
}
