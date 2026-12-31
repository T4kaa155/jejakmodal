// Menjalankan API Express (yang sama dengan versi online) di laptop.
// Dipanggil lewat "npm run lokal", yang juga menyalakan emulator Firebase.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  console.error('Emulator Firebase belum nyala. Jalankan lewat "npm run lokal".');
  process.exit(1);
}
// Data lokal tidak boleh nyambung ke Firebase asli.
delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

const require = createRequire(import.meta.url);
const { app } = require("./lib/app.js");
const port = Number(process.env.PORT) || 3001;

const server = app.listen(port, () => {
  console.log(`\nAPI JejakModal   : http://localhost:${port}`);
  console.log("Isi database     : http://localhost:4000");
  console.log(`Kunci Gemini     : ${process.env.GEMINI_API_KEY ? "terisi" : "belum diisi (functions/.env.local)"}`);
  console.log("Matikan server   : Ctrl+C\n");
  isiDataDemo();
});
server.on("error", (err) => {
  console.error(err.code === "EADDRINUSE" ? `Port ${port} sedang dipakai program lain.` : err.message);
  process.exit(1);
});

// Data emulator hilang tiap server dimatikan, jadi data Bu Rina diisi ulang di sini.
function isiDataDemo() {
  const { DEMO_EMAIL, DEMO_PASSWORD } = process.env;
  if (!DEMO_EMAIL || !DEMO_PASSWORD) {
    console.log("Data demo dilewati: DEMO_EMAIL dan DEMO_PASSWORD belum ada di functions/.env.local.");
    return;
  }
  const seed = fileURLToPath(new URL("../seed-bu-rina.mjs", import.meta.url));
  spawn(
    process.execPath,
    [seed, `http://localhost:${port}`, "kunci-lokal", DEMO_EMAIL, DEMO_PASSWORD],
    { stdio: "inherit" }
  );
}
