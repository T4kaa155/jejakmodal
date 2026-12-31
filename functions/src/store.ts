import { CollectionReference } from "firebase-admin/firestore";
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

/** Hitung ulang rekap bulanan dan skor. Panggil tiap transaksi atau profil berubah. */
export async function recalculateUserFinancials(uid: string): Promise<{
  summaries: MonthlySummary[];
  latestScore: ReadinessScore | null;
}> {
  const userRef = getUserRef(uid);

  const [allTxs, existingSummariesSnap, profileSnap] = await Promise.all([
    getTransactions(uid),
    userRef.collection("monthly_summaries").get(),
    userRef.get(),
  ]);

  const summaries = calculateMonthlySummaries(allTxs);
  const validMonthKeys = new Set(summaries.map((s) => s.monthKey));
  const batch = db.batch();
  let hasWrites = false;

  for (const doc of existingSummariesSnap.docs) {
    if (!validMonthKeys.has(doc.id)) {
      batch.delete(doc.ref);
      hasWrites = true;
    }
  }

  for (const summary of summaries) {
    const summaryRef = userRef
      .collection("monthly_summaries")
      .doc(summary.monthKey);
    batch.set(summaryRef, summary);
    hasWrites = true;
  }

  let latestScore: ReadinessScore | null = null;
  if (profileSnap.exists) {
    const profile = profileSnap.data() as UserProfile;
    const currentMonthKey = getCurrentMonthKeyWib();
    latestScore = calculateReadinessScore(profile, summaries);

    const scoreRef = userRef.collection("readiness_scores").doc("latest");
    const historyRef = userRef
      .collection("readiness_scores")
      .doc(currentMonthKey);

    batch.set(scoreRef, latestScore);
    batch.set(historyRef, { ...latestScore, monthKey: currentMonthKey });
    hasWrites = true;
  }

  if (hasWrites) {
    await batch.commit();
  }

  return { summaries, latestScore };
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
