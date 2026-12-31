import {
  CollectionReference,
  Transaction as FirestoreTransaction,
} from "firebase-admin/firestore";
import { getCurrentMonthKeyWib } from "./dates";
import { db, getUserRef } from "./firebase";
import {
  calculateMonthlySummaries,
  getAverageNetProfit,
  getScoringMonths,
} from "./services/finance";
import { MAX_REVIEWS_READ } from "./services/ai/personas";
import { calculateReadinessScore } from "./services/scoring";
import {
  MonthlySummary,
  ReadinessScore,
  Review,
  Transaction,
  UserProfile,
} from "./types";

/** Lebih dari bawaannya (5), karena user bisa mengirim banyak request sekaligus. */
const MAX_ATTEMPTS = 10;

export async function getSavedProfile(
  uid: string
): Promise<Partial<UserProfile> | undefined> {
  const profileSnap = await getUserRef(uid).get();
  return profileSnap.data() as Partial<UserProfile> | undefined;
}

/** Nama penjual di chat WA, supaya AI tahu mana pesan dari penjual. */
export async function getOwnerNames(uid: string): Promise<string[]> {
  const profile = await getSavedProfile(uid);
  return [profile?.ownerName, profile?.businessName].filter(
    (name): name is string => Boolean(name)
  );
}

export async function getTransactions(uid: string): Promise<Transaction[]> {
  const snap = await getUserRef(uid).collection("transactions").get();
  return snap.docs.map((doc) => ({
    ...(doc.data() as Transaction),
    id: doc.id,
  }));
}

/** Ulasan terbaru, sebanyak yang dibaca AI. */
export async function getLatestReviews(uid: string): Promise<Review[]> {
  const snap = await getUserRef(uid)
    .collection("reviews")
    .orderBy("createdAt", "desc")
    .limit(MAX_REVIEWS_READ)
    .get();
  return snap.docs.map((doc) => doc.data() as Review);
}

/** null kalau belum ada transaksi yang dikonfirmasi. */
export async function getRecentNetProfit(uid: string): Promise<number | null> {
  const snap = await getUserRef(uid)
    .collection("monthly_summaries")
    .orderBy("monthKey", "desc")
    .limit(7)
    .get();
  if (snap.empty) return null;

  const summaries = snap.docs.map((doc) => doc.data() as MonthlySummary);
  return getAverageNetProfit(
    getScoringMonths(summaries, getCurrentMonthKeyWib()),
    6
  );
}

interface UserData {
  transactions: Transaction[];
  profile: UserProfile | undefined;
}

interface FinancialSummary {
  summaries: MonthlySummary[];
  latestScore: ReadinessScore | null;
}

/**
 * Ubah transaksi atau profil, lalu hitung ulang rekap dan skornya, dalam satu
 * transaksi Firestore. Jadi dua request bersamaan tidak saling menimpa, dan kalau
 * gagal di tengah tidak ada yang tersimpan separuh.
 *
 * change menulis perubahannya lewat t, lalu mengembalikan data sesudah diubah.
 * Kalau datanya null, rekap dan skor tidak dihitung ulang. change bisa dijalankan
 * lebih dari sekali, jadi jangan mengubah apa pun di luar t.
 */
export async function changeUserData<T>(
  uid: string,
  change: (
    current: UserData,
    t: FirestoreTransaction
  ) => { data: UserData | null; result: T }
): Promise<FinancialSummary & { result: T }> {
  const userRef = getUserRef(uid);
  const summariesRef = userRef.collection("monthly_summaries");
  const scoresRef = userRef.collection("readiness_scores");

  return db.runTransaction(
    async (t) => {
      const [txSnap, summariesSnap, profileSnap] = await Promise.all([
        t.get(userRef.collection("transactions")),
        t.get(summariesRef),
        t.get(userRef),
      ]);
      const { data, result } = change(
        {
          transactions: txSnap.docs.map((doc) => ({
            ...(doc.data() as Transaction),
            id: doc.id,
          })),
          profile: profileSnap.data() as UserProfile | undefined,
        },
        t
      );
      if (!data) return { summaries: [], latestScore: null, result };

      const summaries = calculateMonthlySummaries(data.transactions);
      const validMonthKeys = new Set(summaries.map((s) => s.monthKey));
      for (const doc of summariesSnap.docs) {
        if (!validMonthKeys.has(doc.id)) t.delete(doc.ref);
      }
      for (const summary of summaries) {
        t.set(summariesRef.doc(summary.monthKey), summary);
      }

      let latestScore: ReadinessScore | null = null;
      if (data.profile) {
        const monthKey = getCurrentMonthKeyWib();
        latestScore = calculateReadinessScore(
          data.profile,
          summaries,
          undefined,
          monthKey
        );
        t.set(scoresRef.doc("latest"), latestScore);
        t.set(scoresRef.doc(monthKey), { ...latestScore, monthKey });
      }
      return { summaries, latestScore, result };
    },
    { maxAttempts: MAX_ATTEMPTS }
  );
}

export async function recalculateUserFinancials(
  uid: string
): Promise<FinancialSummary> {
  return changeUserData(uid, (data) => ({ data, result: null }));
}

export async function deleteCollectionDocs(
  collectionRef: CollectionReference
): Promise<number> {
  let deletedTotal = 0;
  const batchSize = 400;

  while (true) {
    const snap = await collectionRef.limit(batchSize).get();
    if (snap.empty) break;

    const batch = db.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
    deletedTotal += snap.size;

    if (snap.size < batchSize) break;
  }

  return deletedTotal;
}
