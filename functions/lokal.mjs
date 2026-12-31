// Dipanggil "npm run lokal" dan "npm run test:emulator": menyiapkan Java, lalu menyalakan
// emulator Firebase dengan server-lokal.mjs atau tes otomatis.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIN_JAVA = 21;
const folder = path.dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };

function versiJava(java) {
  const { stdout, stderr } = spawnSync(java, ["-version"], { encoding: "utf8" });
  const match = /version "(\d+)/.exec(`${stderr ?? ""}${stdout ?? ""}`);
  return match ? Number(match[1]) : 0;
}

if (versiJava("java") < MIN_JAVA) {
  // Android Studio membawa Java sendiri yang biasanya lebih baru.
  const bawaan = [
    process.env.JAVA_HOME,
    process.platform === "win32" &&
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Android", "Android Studio", "jbr"),
    process.platform === "darwin" && "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
  ].filter(Boolean);
  const exe = process.platform === "win32" ? "java.exe" : "java";
  const home = bawaan.find((dir) => {
    const java = path.join(dir, "bin", exe);
    return existsSync(java) && versiJava(java) >= MIN_JAVA;
  });
  if (!home) {
    console.error(`Butuh Java ${MIN_JAVA} atau lebih baru. Install dulu dari https://adoptium.net, lalu coba lagi.`);
    process.exit(1);
  }
  // Di Windows nama variabelnya bisa "Path", jadi pakai nama yang sudah ada.
  const kunciPath = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env.JAVA_HOME = home;
  env[kunciPath] = `${path.join(home, "bin")}${path.delimiter}${env[kunciPath] ?? ""}`;
}

if (process.platform === "win32") {
  // Di sebagian laptop Windows, Java gagal membuat soket di folder Temp dan emulator Firestore crash.
  const soket = path.join(folder, "node_modules", ".jt");
  mkdirSync(soket, { recursive: true });
  env.JAVA_TOOL_OPTIONS = `${env.JAVA_TOOL_OPTIONS ?? ""} -Djdk.net.unixdomain.tmpdir="${soket}"`.trim();
}

const perintah =
  process.argv[2] === "tes"
    ? '"npm test"'
    : '--ui "node --env-file-if-exists=.env.local server-lokal.mjs"';
const emulator = spawn(
  `npx -y firebase-tools@15 emulators:exec --only auth,firestore --project demo-jejakmodal ${perintah}`,
  { cwd: folder, env, shell: true, stdio: "inherit" }
);
// Ctrl+C juga sampai ke emulator; tunggu sampai emulatornya mati dengan rapi.
process.on("SIGINT", () => {});
emulator.on("exit", (code) => process.exit(code ?? 0));
