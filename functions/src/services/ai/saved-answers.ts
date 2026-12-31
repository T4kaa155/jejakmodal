import { createHash } from "node:crypto";
import { DocumentReference } from "firebase-admin/firestore";
import { db, getUserRef } from "../../firebase";
import { GenerateJson, GeminiRequest } from "./gemini";
import { createUserAi } from "./user-ai";

/** Isi nota cuma perlu sebentar. Persona dan promo lebih lama supaya hasilnya konsisten. */
const KEEP_DAYS: Record<GeminiRequest["task"], number> = { read: 1, think: 30 };
const MAX_CLEANUP = 100;

interface SavedAnswer {
  answer: string;
  expiresAt: string;
}

export interface SavedAi {
  generateJson: GenerateJson;
  isReused: () => boolean;
  /** Panggil setelah jawabannya lolos pemeriksaan, supaya jawaban rusak tidak dipakai ulang. */
  save: () => Promise<void>;
}

/** Permintaan yang persis sama memakai jawaban tersimpan, tanpa memakai kuota Gemini. */
export function createSavedAi(uid: string, forceNew: boolean): SavedAi {
  const collection = getUserRef(uid).collection("ai_answers");
  const askGemini = createUserAi(uid);
  let isReused = false;
  let pending: { ref: DocumentReference; data: SavedAnswer } | undefined;

  return {
    isReused: () => isReused,

    generateJson: async (request) => {
      const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
      const ref = collection.doc(hash);
      if (!forceNew) {
        const saved = (await ref.get()).data() as SavedAnswer | undefined;
        if (saved?.answer && saved.expiresAt > new Date().toISOString()) {
          isReused = true;
          return JSON.parse(saved.answer);
        }
      }

      const answer = await askGemini(request);
      const expiresAt = new Date(Date.now() + KEEP_DAYS[request.task] * 86_400_000);
      pending = {
        ref,
        data: { answer: JSON.stringify(answer), expiresAt: expiresAt.toISOString() },
      };
      return answer;
    },

    save: async () => {
      if (!pending) return;
      try {
        const expired = await collection
          .where("expiresAt", "<=", new Date().toISOString())
          .limit(MAX_CLEANUP)
          .get();
        const batch = db.batch();
        for (const doc of expired.docs) batch.delete(doc.ref);
        batch.set(pending.ref, pending.data);
        await batch.commit();
      } catch (err) {
        // Cuma penghemat kuota, jadi hasil untuk user tetap dikirim.
        console.error("Jawaban AI gagal disimpan:", (err as Error).message);
      }
    },
  };
}
