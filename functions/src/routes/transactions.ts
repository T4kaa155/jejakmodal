import { Router } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { getTodayWib } from "../dates";
import { ApiError } from "../errors";
import { db, getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { extractTransactions } from "../services/ai/extract";
import { createSavedAi } from "../services/ai/saved-answers";
import { detectDuplicateTransaction } from "../services/finance";
import {
  getOwnerNames,
  getSavedProfile,
  getTransactions,
  recalculateUserFinancials,
} from "../store";
import { ReadinessScore, Transaction } from "../types";
import {
  addTransactionsSchema,
  confirmTransactionsSchema,
  deleteTransactionSchema,
  extractTransactionsSchema,
  updateTransactionSchema,
} from "../validators";

const router = Router();

// Membaca nota, chat WA, atau mutasi QRIS. Hasilnya belum disimpan: user mengecek
// dulu, lalu frontend mengirimnya ke /addTransactions.
router.post(
  "/extractTransactions",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { forceNew, ...input } = validateInput(
      extractTransactionsSchema,
      req.body ?? {}
    );

    const ownerNames =
      input.sourceType === "wa_chat_txt" ? await getOwnerNames(uid) : [];

    const businessName =
      input.sourceType === "receipt_img"
        ? (await getSavedProfile(uid))?.businessName
        : undefined;

    const ai = createSavedAi(uid, forceNew);
    const result = await extractTransactions(
      input,
      { today: getTodayWib(), ownerNames, businessName },
      ai.generateJson
    );
    await ai.save();
    res.json({ ...result, isReused: ai.isReused() });
  })
);

router.post(
  "/addTransactions",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { transactions } = validateInput(addTransactionsSchema, req.body ?? {});

    const txCollection = getUserRef(uid).collection("transactions");
    const existingTxs = await getTransactions(uid);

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
  })
);

router.post(
  "/confirmTransactions",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { transactionIds } = validateInput(
      confirmTransactionsSchema,
      req.body ?? {}
    );

    const txCollection = getUserRef(uid)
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
  })
);

router.post(
  "/updateTransaction",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { transactionId, ...changes } = validateInput(
      updateTransactionSchema,
      req.body ?? {}
    );

    const txRef = getUserRef(uid)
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
  })
);

router.post(
  "/deleteTransaction",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { transactionId } = validateInput(
      deleteTransactionSchema,
      req.body ?? {}
    );

    const txRef = getUserRef(uid)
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
  })
);

export default router;
