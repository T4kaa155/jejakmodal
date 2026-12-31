import cors from "cors";
import express, { NextFunction, Request, Response, Router } from "express";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { CollectionReference, FieldValue, getFirestore } from "firebase-admin/firestore";
import { getCurrentMonthKeyWib, getTodayWib } from "./dates";
import {
  IdeaTest,
  MonthlySummary,
  PersonaSet,
  ReadinessScore,
  Review,
  Transaction,
  UserProfile,
} from "./types";
import {
  calculateIdeaFinance,
  calculateMonthlySummaries,
  detectDuplicateTransaction,
  getAverageNetProfit,
  getScoringMonths,
} from "./services/finance";
import { simulateKur as runKurSimulation } from "./services/kur";
import { calculateReadinessScore } from "./services/scoring";
import { extractTransactions } from "./services/ai/extract";
import { AiError, AiErrorCode, generateJson } from "./services/ai/gemini";
import { testIdea } from "./services/ai/ideas";
import {
  buildPersonas,
  MAX_REVIEWS_READ,
  MIN_REVIEWS,
} from "./services/ai/personas";
import { extractReviews } from "./services/ai/reviews";
import {
  addTransactionsSchema,
  confirmTransactionsSchema,
  deleteAccountDataSchema,
  deleteTransactionSchema,
  extractTransactionsSchema,
  importReviewsSchema,
  simulateKurSchema,
  testIdeaSchema,
  updateTransactionSchema,
  userProfileSchema,
} from "./validators";

function initFirebase(): void {
  if (getApps().length > 0) return;

  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (rawServiceAccount) {
    const parsed = JSON.parse(rawServiceAccount);
    if (typeof parsed.private_key === "string") {
      parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    }
    initializeApp({
      credential: cert(parsed),
    });
    return;
  }

  initializeApp();
}

initFirebase();
const db = getFirestore();

class ApiError extends Error {
  httpStatus: number;
  code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

const AI_HTTP_STATUS: Record<AiErrorCode, number> = {
  UNREADABLE_INPUT: 422,
  RESOURCE_EXHAUSTED: 429,
  UNAVAILABLE: 503,
};

function handleError(res: Response, err: unknown): void {
  if (err instanceof AiError) {
    res.status(AI_HTTP_STATUS[err.code]).json({
      error: { status: err.code, message: err.message },
    });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.httpStatus).json({
      error: { status: err.code, message: err.message },
    });
    return;
  }

  console.error("Server error:", err);
  res.status(500).json({
    error: {
      status: "INTERNAL",
      message: "Terjadi kesalahan pada server.",
    },
  });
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
    throw new ApiError(400, "INVALID_ARGUMENT", `Data tidak valid: ${messages}`);
  }
  return result.data;
}

async function deleteCollectionDocs(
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

async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new ApiError(
        401,
        "UNAUTHENTICATED",
        "Silakan login terlebih dahulu sebelum mengakses fitur ini."
      );
    }

    const idToken = authHeader.slice("Bearer ".length).trim();
    if (!idToken) {
      throw new ApiError(401, "UNAUTHENTICATED", "Token login tidak ditemukan.");
    }

    const decoded = await getAuth().verifyIdToken(idToken);
    res.locals.uid = decoded.uid;
    next();
  } catch (err) {
    if (err instanceof ApiError) {
      handleError(res, err);
      return;
    }

    res.status(401).json({
      error: {
        status: "UNAUTHENTICATED",
        message: "Token login tidak valid atau sudah kedaluwarsa.",
      },
    });
  }
}

async function recalculateUserFinancials(uid: string): Promise<{
  summaries: MonthlySummary[];
  latestScore: ReadinessScore | null;
}> {
  const userRef = db.collection("users").doc(uid);

  const [txSnap, existingSummariesSnap, profileSnap] = await Promise.all([
    userRef.collection("transactions").get(),
    userRef.collection("monthly_summaries").get(),
    userRef.get(),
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

export const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: "2mb" }));
app.use(
  (
    err: Error & { type?: string },
    _req: Request,
    res: Response,
    next: NextFunction
  ) => {
    if (err.type === "entity.parse.failed") {
      res.status(400).json({
        error: {
          status: "INVALID_ARGUMENT",
          message: "Format JSON pada body request tidak valid.",
        },
      });
      return;
    }
    if (err.type === "entity.too.large") {
      res.status(413).json({
        error: {
          status: "PAYLOAD_TOO_LARGE",
          message: "File terlalu besar. Kecilkan foto atau kirim sebagian dulu.",
        },
      });
      return;
    }
    next(err);
  }
);

const router = Router();

router.get("/", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "JejakModal Backend API",
    timestamp: new Date().toISOString(),
  });
});

router.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "JejakModal Backend API",
    timestamp: new Date().toISOString(),
  });
});

router.post("/saveUserProfile", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const input = validateInput(userProfileSchema, req.body ?? {});

    const userRef = db.collection("users").doc(uid);
    const existingSnap = await userRef.get();
    const existingData = existingSnap.exists
      ? (existingSnap.data() as Partial<UserProfile>)
      : undefined;

    const nowIso = new Date().toISOString();
    const targetPlafond = input.targetPlafond ?? existingData?.targetPlafond;
    const targetTenorMonths =
      input.targetTenorMonths ?? existingData?.targetTenorMonths;

    const profile: UserProfile = {
      uid,
      ownerName: input.ownerName,
      businessName: input.businessName,
      businessCategory: input.businessCategory,
      startedAt: input.startedAt,
      hasSeparateAccount: input.hasSeparateAccount,
      hasBusinessQris: input.hasBusinessQris,
      legalDocs: input.legalDocs,
      ...(targetPlafond !== undefined ? { targetPlafond } : {}),
      ...(targetTenorMonths !== undefined ? { targetTenorMonths } : {}),
      createdAt: existingData?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    await userRef.set(profile);
    const { latestScore } = await recalculateUserFinancials(uid);

    res.json({
      message: "Profil usaha berhasil disimpan.",
      profile,
      latestScore,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/addTransactions", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const { transactions } = validateInput(addTransactionsSchema, req.body ?? {});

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
    let lowConfidenceCount = 0;
    let shouldRecalculate = false;

    for (const tx of transactions) {
      const confidence = tx.confidence ?? 1;
      const candidate: Transaction = {
        date: tx.date,
        ...(tx.isDateGuessed ? { isDateGuessed: true } : {}),
        monthKey: tx.date.slice(0, 7),
        type: tx.type,
        amount: Math.round(tx.amount),
        category: tx.category,
        description: tx.description,
        channel: tx.channel,
        sourceType: tx.sourceType,
        ...(tx.sourceId ? { sourceId: tx.sourceId } : {}),
        confidence,
        needsReview: false,
        isDuplicate: false,
        status: tx.status,
        createdAt: nowIso,
      };

      const dupCheck = detectDuplicateTransaction(
        candidate,
        existingTxs,
        savedTxs
      );
      const isDuplicate = dupCheck.isDuplicate;
      const isLowConfidence = confidence < 0.85;

      if (isDuplicate) duplicateCount++;
      if (isLowConfidence) lowConfidenceCount++;

      const needsReview = isDuplicate || isLowConfidence;
      const finalStatus = needsReview ? "draft" : tx.status;
      if (finalStatus === "confirmed") shouldRecalculate = true;

      const newDocRef = txCollection.doc();
      const txToSave: Transaction = {
        ...candidate,
        isDuplicate,
        ...(dupCheck.matchedTxId ? { duplicateOf: dupCheck.matchedTxId } : {}),
        needsReview,
        status: finalStatus,
      };

      batch.set(newDocRef, txToSave);

      const savedWithId: Transaction = { ...txToSave, id: newDocRef.id };
      savedTxs.push(savedWithId);
    }

    await batch.commit();

    let latestScore: ReadinessScore | null = null;
    if (shouldRecalculate) {
      const recalc = await recalculateUserFinancials(uid);
      latestScore = recalc.latestScore;
    }

    res.json({
      message: `${savedTxs.length} transaksi tersimpan (${duplicateCount} terindikasi ganda, ${lowConfidenceCount} perlu dicek ulang).`,
      addedCount: savedTxs.length,
      duplicateCount,
      lowConfidenceCount,
      transactions: savedTxs,
      latestScore,
    });
  } catch (err) {
    handleError(res, err);
  }
});

async function getSavedProfile(
  uid: string
): Promise<Partial<UserProfile> | undefined> {
  const profileSnap = await db.collection("users").doc(uid).get();
  return profileSnap.data() as Partial<UserProfile> | undefined;
}

/** Nama penjual di chat WA, supaya AI tahu mana pesan dari penjual. */
async function getOwnerNames(uid: string): Promise<string[]> {
  const profile = await getSavedProfile(uid);
  return [profile?.ownerName, profile?.businessName].filter(
    (name): name is string => Boolean(name)
  );
}

// Membaca nota, chat WA, atau mutasi QRIS. Hasilnya belum disimpan: user mengecek
// dulu, lalu frontend mengirimnya ke /addTransactions.
router.post(
  "/extractTransactions",
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const uid = String(res.locals.uid);
      const input = validateInput(extractTransactionsSchema, req.body ?? {});

      const ownerNames =
        input.sourceType === "wa_chat_txt" ? await getOwnerNames(uid) : [];

      const businessName =
        input.sourceType === "receipt_img"
          ? (await getSavedProfile(uid))?.businessName
          : undefined;

      const result = await extractTransactions(
        input,
        { today: getTodayWib(), ownerNames, businessName },
        generateJson
      );
      res.json(result);
    } catch (err) {
      handleError(res, err);
    }
  }
);

router.post("/importReviews", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const input = validateInput(importReviewsSchema, req.body ?? {});

    const ownerNames =
      input.source === "wa_chat" ? await getOwnerNames(uid) : [];
    const { reviews, warnings } = await extractReviews(
      input,
      { today: getTodayWib(), ownerNames },
      generateJson
    );

    const collection = db.collection("users").doc(uid).collection("reviews");
    const unique = [...new Map(reviews.map((r) => [r.id, r])).values()];
    const snaps =
      unique.length > 0
        ? await db.getAll(...unique.map((r) => collection.doc(r.id)))
        : [];
    const createdAt = new Date().toISOString();
    const added: Review[] = unique
      .filter((_, index) => !snaps[index].exists)
      .map((review) => ({ ...review, createdAt }));

    if (added.length > 0) {
      const batch = db.batch();
      for (const review of added) batch.set(collection.doc(review.id), review);
      await batch.commit();
    }
    const total = await collection.count().get();

    res.json({
      addedCount: added.length,
      skippedCount: reviews.length - added.length,
      totalReviews: total.data().count,
      reviews: added,
      warnings,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/buildPersonas", requireAuth, async (_req: Request, res: Response) => {
  try {
    const userRef = db.collection("users").doc(String(res.locals.uid));
    const snap = await userRef
      .collection("reviews")
      .orderBy("createdAt", "desc")
      .limit(MAX_REVIEWS_READ)
      .get();
    if (snap.size < MIN_REVIEWS) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        `Butuh minimal ${MIN_REVIEWS} ulasan, sekarang baru ada ${snap.size}.`
      );
    }

    const result: PersonaSet = {
      ...(await buildPersonas(
        snap.docs.map((doc) => doc.data() as Review),
        generateJson
      )),
      createdAt: new Date().toISOString(),
    };
    await userRef.collection("personas").doc("latest").set(result);
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/testIdea", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const idea = validateInput(testIdeaSchema, req.body ?? {});

    const userRef = db.collection("users").doc(uid);
    const [personaSnap, reviewsSnap] = await Promise.all([
      userRef.collection("personas").doc("latest").get(),
      userRef
        .collection("reviews")
        .orderBy("createdAt", "desc")
        .limit(MAX_REVIEWS_READ)
        .get(),
    ]);
    if (!personaSnap.exists) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ada persona. Kumpulkan ulasan dan buat persona dulu."
      );
    }

    const [reaction, averageNetProfit] = await Promise.all([
      testIdea(
        idea,
        personaSnap.data() as PersonaSet,
        reviewsSnap.docs.map((doc) => doc.data() as Review),
        generateJson
      ),
      getRecentNetProfit(uid),
    ]);
    const testRef = userRef.collection("idea_tests").doc();
    const result: IdeaTest = {
      testId: testRef.id,
      idea,
      ...reaction,
      finance: calculateIdeaFinance(
        averageNetProfit,
        idea.currentPrice,
        idea.newPrice
      ),
      createdAt: new Date().toISOString(),
    };
    await testRef.set(result);
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post(
  "/confirmTransactions",
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const uid = String(res.locals.uid);
      const { transactionIds } = validateInput(
        confirmTransactionsSchema,
        req.body ?? {}
      );

      const txCollection = db
        .collection("users")
        .doc(uid)
        .collection("transactions");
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
          duplicateOf: FieldValue.delete(),
        });
        confirmedCount++;
      }

      if (confirmedCount > 0) {
        await batch.commit();
      }

      const { summaries, latestScore } = await recalculateUserFinancials(uid);

      res.json({
        message: `${confirmedCount} transaksi dikonfirmasi.`,
        confirmedCount,
        summariesCount: summaries.length,
        latestScore,
      });
    } catch (err) {
      handleError(res, err);
    }
  }
);

async function handleGetDashboard(req: Request, res: Response): Promise<void> {
  void req;
  try {
    const uid = String(res.locals.uid);
    const userRef = db.collection("users").doc(uid);

    // Skor terakhir bisa dihitung di bulan lalu, waktu bulan itu belum selesai.
    const savedScore = (
      await userRef.collection("readiness_scores").doc("latest").get()
    ).data() as ReadinessScore | undefined;
    if (
      savedScore &&
      getCurrentMonthKeyWib(new Date(savedScore.calculatedAt)) !==
        getCurrentMonthKeyWib()
    ) {
      await recalculateUserFinancials(uid);
    }

    const [profileSnap, summariesSnap, scoresSnap, draftSnap] =
      await Promise.all([
        userRef.get(),
        userRef
          .collection("monthly_summaries")
          .orderBy("monthKey", "desc")
          .limit(12)
          .get(),
        userRef.collection("readiness_scores").get(),
        userRef.collection("transactions").where("status", "==", "draft").get(),
      ]);

    const profile = profileSnap.exists
      ? (profileSnap.data() as UserProfile)
      : null;
    const summaries: MonthlySummary[] = summariesSnap.docs
      .map((doc) => doc.data() as MonthlySummary)
      .reverse();

    const latestDoc = scoresSnap.docs.find((doc) => doc.id === "latest");
    const latestScore = latestDoc
      ? (latestDoc.data() as ReadinessScore)
      : null;

    const scoreHistory: ReadinessScore[] = scoresSnap.docs
      .filter((doc) => doc.id !== "latest")
      .map((doc) => ({
        ...(doc.data() as ReadinessScore),
        monthKey: doc.id,
      }))
      .sort((a, b) => (a.monthKey ?? "").localeCompare(b.monthKey ?? ""))
      .slice(-12);

    res.json({
      profile,
      summaries,
      latestScore,
      scoreHistory,
      pendingReviewCount: draftSnap.size,
    });
  } catch (err) {
    handleError(res, err);
  }
}

router.get("/getDashboardSummary", requireAuth, handleGetDashboard);
router.post("/getDashboardSummary", requireAuth, handleGetDashboard);

/** null kalau belum ada transaksi yang dikonfirmasi. */
async function getRecentNetProfit(uid: string): Promise<number | null> {
  const snap = await db
    .collection("users")
    .doc(uid)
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

router.post("/simulateKur", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const { targetPlafond, tenorMonths, bankName, saveAsTarget } = validateInput(
      simulateKurSchema,
      req.body ?? {}
    );

    const userRef = db.collection("users").doc(uid);
    const avgNetProfit = (await getRecentNetProfit(uid)) ?? 0;
    const result = runKurSimulation(
      targetPlafond,
      tenorMonths,
      avgNetProfit,
      bankName
    );

    if (saveAsTarget) {
      const profileSnap = await userRef.get();
      if (!profileSnap.exists) {
        throw new ApiError(
          400,
          "INVALID_ARGUMENT",
          "Lengkapi profil usaha terlebih dahulu sebelum menyimpan target pinjaman."
        );
      }

      await userRef.update({
        targetPlafond,
        targetTenorMonths: tenorMonths,
        updatedAt: new Date().toISOString(),
      });

      const { latestScore } = await recalculateUserFinancials(uid);
      res.json({
        ...result,
        savedAsTarget: true,
        latestScore,
      });
      return;
    }

    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/updateTransaction", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const { transactionId, ...changes } = validateInput(
      updateTransactionSchema,
      req.body ?? {}
    );

    const txRef = db
      .collection("users")
      .doc(uid)
      .collection("transactions")
      .doc(transactionId);
    const snap = await txRef.get();

    if (!snap.exists) {
      throw new ApiError(404, "NOT_FOUND", "Transaksi tidak ditemukan.");
    }

    const updates: Record<string, string | number | boolean | FieldValue> = {};
    if (changes.date !== undefined) {
      updates.date = changes.date;
      updates.monthKey = changes.date.slice(0, 7);
      updates.isDateGuessed = FieldValue.delete();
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
        updates.duplicateOf = FieldValue.delete();
      }
    }

    await txRef.update(updates);
    const { summaries, latestScore } = await recalculateUserFinancials(uid);

    const updatedSnap = await txRef.get();
    const transaction: Transaction = {
      ...(updatedSnap.data() as Transaction),
      id: updatedSnap.id,
    };

    res.json({
      message: "Transaksi berhasil diperbarui.",
      transaction,
      summariesCount: summaries.length,
      latestScore,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/deleteTransaction", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const { transactionId } = validateInput(
      deleteTransactionSchema,
      req.body ?? {}
    );

    const txRef = db
      .collection("users")
      .doc(uid)
      .collection("transactions")
      .doc(transactionId);
    const snap = await txRef.get();

    if (!snap.exists) {
      throw new ApiError(404, "NOT_FOUND", "Transaksi tidak ditemukan.");
    }

    await txRef.delete();
    const { summaries, latestScore } = await recalculateUserFinancials(uid);

    res.json({
      message: "Transaksi berhasil dihapus.",
      deletedId: transactionId,
      summariesCount: summaries.length,
      latestScore,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post(
  "/deleteAccountData",
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const uid = String(res.locals.uid);
      const { deleteAuthUser } = validateInput(
        deleteAccountDataSchema,
        req.body ?? {}
      );

      const userRef = db.collection("users").doc(uid);
      const [
        deletedTransactions,
        deletedSummaries,
        deletedScores,
        deletedReviews,
        deletedPersonas,
        deletedIdeaTests,
      ] = await Promise.all([
        deleteCollectionDocs(userRef.collection("transactions")),
        deleteCollectionDocs(userRef.collection("monthly_summaries")),
        deleteCollectionDocs(userRef.collection("readiness_scores")),
        deleteCollectionDocs(userRef.collection("reviews")),
        deleteCollectionDocs(userRef.collection("personas")),
        deleteCollectionDocs(userRef.collection("idea_tests")),
      ]);
      const profileSnap = await userRef.get();
      const deletedProfile = profileSnap.exists;
      if (deletedProfile) {
        await userRef.delete();
      }

      let authDeleted = false;
      if (deleteAuthUser) {
        await getAuth().deleteUser(uid);
        authDeleted = true;
      }

      res.json({
        message: authDeleted
          ? "Seluruh data dan akun pengguna berhasil dihapus."
          : "Seluruh data pengguna di database berhasil dihapus.",
        deleted: {
          profile: deletedProfile,
          transactions: deletedTransactions,
          monthlySummaries: deletedSummaries,
          readinessScores: deletedScores,
          reviews: deletedReviews,
          personas: deletedPersonas,
          ideaTests: deletedIdeaTests,
          authUser: authDeleted,
        },
      });
    } catch (err) {
      handleError(res, err);
    }
  }
);

app.use("/", router);
app.use("/api", router);
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: { status: "NOT_FOUND", message: "Endpoint tidak ditemukan." },
  });
});

export default app;