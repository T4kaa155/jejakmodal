import cors from "cors";
import express, { NextFunction, Request, Response, Router } from "express";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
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

function handleError(res: Response, err: unknown): void {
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

    res.json({
      message: `${savedTxs.length} transaksi tersimpan (${duplicateCount} terindikasi ganda).`,
      addedCount: savedTxs.length,
      duplicateCount,
      transactions: savedTxs,
      latestScore,
    });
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

    res.json({
      profile,
      summaries,
      latestScore,
      pendingReviewCount: draftSnap.size,
    });
  } catch (err) {
    handleError(res, err);
  }
}

router.get("/getDashboardSummary", requireAuth, handleGetDashboard);
router.post("/getDashboardSummary", requireAuth, handleGetDashboard);

router.post("/simulateKur", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String(res.locals.uid);
    const { targetPlafond, tenorMonths, bankName, saveAsTarget } = validateInput(
      simulateKurSchema,
      req.body ?? {}
    );

    const userRef = db.collection("users").doc(uid);
    const summariesSnap = await userRef
      .collection("monthly_summaries")
      .orderBy("monthKey", "desc")
      .limit(6)
      .get();

    const summaries: MonthlySummary[] = summariesSnap.docs
      .map((doc) => doc.data() as MonthlySummary)
      .reverse();

    const avgNetProfit = getAverageNetProfit(summaries, 6);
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

app.use("/", router);
app.use("/api", router);

app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: { status: "NOT_FOUND", message: "Endpoint tidak ditemukan." },
  });
});

export default app;