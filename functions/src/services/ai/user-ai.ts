import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getTodayWib } from "../../dates";
import { db, getUserRef } from "../../firebase";
import { AiError, generateJson, GenerateJson } from "./gemini";

const DEFAULT_DAILY_LIMIT = 100;

function getDailyLimit(): number {
  const limit = Number(process.env.AI_DAILY_LIMIT);
  return Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_DAILY_LIMIT;
}

function getSecondsUntilMidnightWib(): number {
  const secondsToday = (Math.floor(Date.now() / 1000) + 7 * 3600) % 86_400;
  return 86_400 - secondsToday;
}

/** Catat satu pemakaian, atau tolak kalau jatah hari ini sudah habis. */
async function useQuota(uid: string, date: string): Promise<void> {
  const ref = getUserRef(uid).collection("ai_usage").doc(date);
  const limit = getDailyLimit();
  let isAllowed = true;
  try {
    isAllowed = await db.runTransaction(async (t) => {
      const count = Number((await t.get(ref)).data()?.count ?? 0);
      if (count >= limit) return false;
      t.set(ref, { count: count + 1 });
      return true;
    });
  } catch (err) {
    // Gagal mencatat bukan alasan untuk menolak user.
    console.error("Pemakaian AI gagal dicatat:", (err as Error).message);
  }
  if (!isAllowed) {
    throw new AiError(
      "RESOURCE_EXHAUSTED",
      `Kamu sudah memakai fitur AI ${limit} kali hari ini. Coba lagi besok.`,
      { retryAfterSeconds: getSecondsUntilMidnightWib() }
    );
  }
}

/** Gemini yang sedang gangguan tidak mengurangi jatah user. */
async function returnQuota(uid: string, date: string): Promise<void> {
  try {
    await getUserRef(uid)
      .collection("ai_usage")
      .doc(date)
      .update({ count: FieldValue.increment(-1) });
  } catch (err) {
    console.error("Jatah AI gagal dikembalikan:", (err as Error).message);
  }
}

const running = new Map<string, Promise<unknown>>();

/**
 * Gemini untuk satu user, dengan batas per hari. Permintaan yang persis sama dan
 * masih berjalan (misal tombolnya ditekan dua kali) menunggu jawaban yang sama.
 */
export function createUserAi(uid: string): GenerateJson {
  return (request) => {
    const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    const key = `${uid}/${hash}`;
    const existing = running.get(key);
    if (existing) return existing;

    const call = (async () => {
      const date = getTodayWib();
      await useQuota(uid, date);
      try {
        return await generateJson(request);
      } catch (err) {
        if (!(err instanceof AiError) || err.code !== "UNREADABLE_INPUT") {
          await returnQuota(uid, date);
        }
        throw err;
      }
    })().finally(() => running.delete(key));
    running.set(key, call);
    return call;
  };
}
