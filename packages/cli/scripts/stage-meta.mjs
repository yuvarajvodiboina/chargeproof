import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const CLI_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(CLI_DIR, "../..");
const RAW_BASE = "https://raw.githubusercontent.com/yuvarajvodiboina/chargeproof/main";
const BLOB_BASE = "https://github.com/yuvarajvodiboina/chargeproof/blob/main";

const licenseSrc = path.join(REPO_ROOT, "LICENSE");
if (existsSync(licenseSrc)) {
  copyFileSync(licenseSrc, path.join(CLI_DIR, "LICENSE"));
}

const readmeSrc = path.join(REPO_ROOT, "README.md");
if (existsSync(readmeSrc)) {
  const rawReadme = readFileSync(readmeSrc, "utf8");
  const npmReadme = rawReadme
    .replaceAll("./docs/demo.gif", `${RAW_BASE}/docs/demo.gif`)
    .replaceAll("./docs/demo.tape", `${BLOB_BASE}/docs/demo.tape`)
    .replaceAll("./docs/github-actions.md", `${BLOB_BASE}/docs/github-actions.md`)
    .replaceAll("./examples/nextjs-demo", `${BLOB_BASE}/examples/nextjs-demo`)
    .replaceAll("./.chargeproof/recordings", `${BLOB_BASE}/.chargeproof/recordings`)
    .replaceAll("./LICENSE", `${BLOB_BASE}/LICENSE`);
  writeFileSync(path.join(CLI_DIR, "README.md"), npmReadme, "utf8");
}
