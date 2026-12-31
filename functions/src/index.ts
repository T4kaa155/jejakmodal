import { onRequest } from "firebase-functions/v2/https";
import { app } from "./app";

// Untuk Firebase Functions. Semua endpoint ada di app.ts, sama dengan yang dipakai Vercel.
export const api = onRequest({ region: "asia-southeast2" }, app);
