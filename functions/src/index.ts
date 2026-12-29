import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { setGlobalOptions } from "firebase-functions/v2";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";
import {
  MonthlySummary,
  ReadinessScore,
  Transaction,
  UserProfile,
} from "./types";
import {
  calculateMonthlySummaries,
  detectDuplicateTransaction,
  getAverageNetProfit,
} from "./services/finance";
import { simulateKur as runKurSimulation } from "./services/kur";
import { calculateReadinessScore } from "./services/scoring";
import {
  addTransactionsSchema,
  confirmTransactionsSchema,
  deleteTransactionSchema,
  simulateKurSchema,
  updateTransactionSchema,
  userProfileSchema,
} from "./validators";

initializeApp();
const db = getFirestore();

setGlobalOptions({ region: "asia-southeast2" });

function requireAuth(request: CallableRequest): string {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "Silakan login terlebih dahulu sebelum mengakses fitur ini."
    );
  }
  return request.auth.uid;
}

function validateInput<T>(
  schema: {
    safeParse: (input: unknown) =>
      | { success: true; data: T }
      | { success: false; error: { issues: Array<{ message: string }> } };
  },
  data: unknown
): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const messages = result.error.issues
      .map((issue) => issue.message)
      .join("; ");
    throw new HttpsError("invalid-argument", `Data tidak valid: ${messages}`);
  }
  return result.data;
}

async function recalculateUserFinancials(uid: string): Promise<{
  summaries: MonthlySummary[];
  latestScore: ReadinessScore | null;
}> {
  const userRef = db.collection("users").doc(uid);

  const [txSnap, existingSummariesSnap] = await Promise.all([
    userRef.collection("transactions").get(),
    userRef.collection("monthly_summaries").get(),
  ]);

  const allTxs: Transaction[] = txSnap.docs.map((doc) => ({
    ...(doc.data() as Transaction),
    id: doc.id,
  }));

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
  const profileSnap = await userRef.get();
  if (profileSnap.exists) {
    const profile = profileSnap.data() as UserProfile;
    latestScore = calculateReadinessScore(profile, summaries);
    const scoreRef = userRef.collection("readiness_scores").doc("latest");
    batch.set(scoreRef, latestScore);
    hasWrites = true;
  }

  if (hasWrites) {
    await batch.commit();
  }

  return { summaries, latestScore };
}

export const saveUserProfile = onCall(async (request) => {
  const uid = requireAuth(request);
  const input = validateInput(userProfileSchema, request.data);

  const userRef = db.collection("users").doc(uid);
  const existingSnap = await userRef.get();
  const existingCreatedAt = existingSnap.exists
    ? (existingSnap.data() as Partial<UserProfile>).createdAt
    : undefined;

  const nowIso = new Date().toISOString();
  const profile: UserProfile = {
    uid,
    ...input,
    createdAt: existingCreatedAt ?? nowIso,
    updatedAt: nowIso,
  };

  await userRef.set(profile);
  const { latestScore } = await recalculateUserFinancials(uid);

  return {
    message: "Profil usaha berhasil disimpan.",
    profile,
    latestScore,
  };
});

export const addTransactions = onCall(async (request) => {
  const uid = requireAuth(request);
  const { transactions } = validateInput(addTransactionsSchema, request.data);

  const userRef = db.collection("users").doc(uid);
  const txCollection = userRef.collection("transactions");

  const existingSnap = await txCollection.get();
  const existingTxs: Transaction[] = existingSnap.docs.map((doc) => ({
    ...(doc.data() as Transaction),
    id: doc.id,
  }));

  const nowIso = new Date().toISOString();
  const batch = db.batch();
  const savedTxs: Transaction[] = [];
  let duplicateCount = 0;
  let shouldRecalculate = false;

  for (const tx of transactions) {
    const candidate: Transaction = {
      date: tx.date,
      monthKey: tx.date.slice(0, 7),
      type: tx.type,
      amount: Math.round(tx.amount),
      category: tx.category,
      description: tx.description,
      channel: tx.channel,
      sourceType: tx.sourceType,
      ...(tx.sourceId ? { sourceId: tx.sourceId } : {}),
      confidence: tx.confidence,
      needsReview: false,
      isDuplicate: false,
      status: tx.status,
      createdAt: nowIso,
    };

    const dupCheck = detectDuplicateTransaction(candidate, existingTxs);
    const isDuplicate = dupCheck.isDuplicate;
    if (isDuplicate) duplicateCount++;

    const finalStatus = isDuplicate ? "draft" : tx.status;
    const needsReview = isDuplicate || tx.confidence < 0.85;
    if (finalStatus === "confirmed") shouldRecalculate = true;

    const newDocRef = txCollection.doc();
    const txToSave: Transaction = {
      ...candidate,
      isDuplicate,
      needsReview,
      status: finalStatus,
    };

    batch.set(newDocRef, txToSave);

    const savedWithId: Transaction = { ...txToSave, id: newDocRef.id };
    savedTxs.push(savedWithId);
    existingTxs.push(savedWithId);
  }

  await batch.commit();

  let latestScore: ReadinessScore | null = null;
  if (shouldRecalculate) {
    const recalc = await recalculateUserFinancials(uid);
    latestScore = recalc.latestScore;
  }

  return {
    message: `${savedTxs.length} transaksi tersimpan (${duplicateCount} terindikasi ganda).`,
    addedCount: savedTxs.length,
    duplicateCount,
    transactions: savedTxs,
    latestScore,
  };
});

export const confirmTransactions = onCall(async (request) => {
  const uid = requireAuth(request);
  const { transactionIds } = validateInput(
    confirmTransactionsSchema,
    request.data
  );

  const txCollection = db.collection("users").doc(uid).collection("transactions");
  const batch = db.batch();
  let confirmedCount = 0;

  for (const txId of transactionIds) {
    const docRef = txCollection.doc(txId);
    const snap = await docRef.get();
    if (!snap.exists) continue;

    batch.update(docRef, {
      status: "confirmed",
      needsReview: false,
      isDuplicate: false,
    });
    confirmedCount++;
  }

  if (confirmedCount > 0) {
    await batch.commit();
  }

  const { summaries, latestScore } = await recalculateUserFinancials(uid);

  return {
    message: `${confirmedCount} transaksi dikonfirmasi.`,
    confirmedCount,
    summariesCount: summaries.length,
    latestScore,
  };
});

export const getDashboardSummary = onCall(async (request) => {
  const uid = requireAuth(request);
  const userRef = db.collection("users").doc(uid);

  const [profileSnap, summariesSnap, scoreSnap, draftSnap] = await Promise.all([
    userRef.get(),
    userRef
      .collection("monthly_summaries")
      .orderBy("monthKey", "desc")
      .limit(12)
      .get(),
    userRef.collection("readiness_scores").doc("latest").get(),
    userRef.collection("transactions").where("status", "==", "draft").get(),
  ]);

  const profile = profileSnap.exists ? (profileSnap.data() as UserProfile) : null;
  const summaries: MonthlySummary[] = summariesSnap.docs
    .map((doc) => doc.data() as MonthlySummary)
    .reverse();
  const latestScore = scoreSnap.exists
    ? (scoreSnap.data() as ReadinessScore)
    : null;

  return {
    profile,
    summaries,
    latestScore,
    pendingReviewCount: draftSnap.size,
  };
});

export const simulateKur = onCall(async (request) => {
  const uid = requireAuth(request);
  const { targetPlafond, tenorMonths, bankName } = validateInput(
    simulateKurSchema,
    request.data
  );

  const summariesSnap = await db
    .collection("users")
    .doc(uid)
    .collection("monthly_summaries")
    .orderBy("monthKey", "desc")
    .limit(6)
    .get();

  const summaries: MonthlySummary[] = summariesSnap.docs
    .map((doc) => doc.data() as MonthlySummary)
    .reverse();

  const avgNetProfit = getAverageNetProfit(summaries, 6);
  return runKurSimulation(targetPlafond, tenorMonths, avgNetProfit, bankName);
});

export const updateTransaction = onCall(async (request) => {
  const uid = requireAuth(request);
  const { transactionId, ...changes } = validateInput(
    updateTransactionSchema,
    request.data
  );

  const txRef = db
    .collection("users")
    .doc(uid)
    .collection("transactions")
    .doc(transactionId);
  const snap = await txRef.get();

  if (!snap.exists) {
    throw new HttpsError("not-found", "Transaksi tidak ditemukan.");
  }

  const updates: Record<string, string | number | boolean> = {};
  if (changes.date !== undefined) {
    updates.date = changes.date;
    updates.monthKey = changes.date.slice(0, 7);
  }
  if (changes.type !== undefined) updates.type = changes.type;
  if (changes.amount !== undefined) updates.amount = Math.round(changes.amount);
  if (changes.category !== undefined) updates.category = changes.category;
  if (changes.description !== undefined) updates.description = changes.description;
  if (changes.channel !== undefined) updates.channel = changes.channel;
  if (changes.status !== undefined) {
    updates.status = changes.status;
    if (changes.status === "confirmed") {
      updates.needsReview = false;
      updates.isDuplicate = false;
    }
  }

  await txRef.update(updates);
  const { summaries, latestScore } = await recalculateUserFinancials(uid);

  const updatedSnap = await txRef.get();
  const transaction: Transaction = {
    ...(updatedSnap.data() as Transaction),
    id: updatedSnap.id,
  };

  return {
    message: "Transaksi berhasil diperbarui.",
    transaction,
    summariesCount: summaries.length,
    latestScore,
  };
});

export const deleteTransaction = onCall(async (request) => {
  const uid = requireAuth(request);
  const { transactionId } = validateInput(
    deleteTransactionSchema,
    request.data
  );

  const txRef = db
    .collection("users")
    .doc(uid)
    .collection("transactions")
    .doc(transactionId);
  const snap = await txRef.get();

  if (!snap.exists) {
    throw new HttpsError("not-found", "Transaksi tidak ditemukan.");
  }

  await txRef.delete();
  const { summaries, latestScore } = await recalculateUserFinancials(uid);

  return {
    message: "Transaksi berhasil dihapus.",
    deletedId: transactionId,
    summariesCount: summaries.length,
    latestScore,
  };
});