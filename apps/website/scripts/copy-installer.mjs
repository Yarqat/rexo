// Publishes the installer at https://rexo.email/install.sh.
//
// The single source of truth is installer/install.sh at the repository root.
// This copies it into public/ before every build so the website always serves
// the same script that is in the repository.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "..", "..", "installer", "install.sh");
const target = join(here, "..", "public", "install.sh");

if (!existsSync(source)) {
  console.error(`copy-installer: ${source} not found; the website would serve no installer.`);
  process.exit(1);
}
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log("copy-installer: public/install.sh updated");
