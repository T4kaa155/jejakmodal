import { Router } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { getTodayWib } from "../dates";
import { ApiError } from "../errors";
import { getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { extractTransactions } from "../services/ai/extract";
import { createSavedAi } from "../services/ai/saved-answers";
import { detectDuplicateTransaction, relinkDuplicates } from "../services/finance";
import {
  changeUserData,
  getOwnerNames,
  getSavedProfile,
} from "../store";
import { Transaction } from "../types";
import {
  addTransactionsSchema,
  confirmTransactionsSchema,
  deleteTransactionSchema,
  extractTransactionsSchema,
  updateTransactionSchema,
} from "../validators";

const router = Router();

const CONFIRMED = {
  status: "confirmed",
  needsReview: false,
  isDuplicate: false,
} as const;

function findTransaction(transactions: Transaction[], id: string): Transaction {
  const found = transactions.find((tx) => tx.id === id);
  if (!found) {
    throw new ApiError(404, "NOT_FOUND", "Transaksi tidak ditemukan.");
  }
  return found;
}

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
    const { result, latestScore } = await changeUserData(uid, (current, t) => {
      const nowIso = new Date().toISOString();
      const savedTxs: Transaction[] = [];
      let duplicateCount = 0;
      let lowConfidenceCount = 0;

      for (const tx of transactions) {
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
          confidence: tx.confidence,
          needsReview: false,
          isDuplicate: false,
          status: tx.status,
          createdAt: nowIso,
        };

        const { isDuplicate, matchedTxId } = detectDuplicateTransaction(
          candidate,
          current.transactions,
          savedTxs
        );
        const isLowConfidence = tx.confidence < 0.85;
        if (isDuplicate) duplicateCount++;
        if (isLowConfidence) lowConfidenceCount++;
        const needsReview = isDuplicate || isLowConfidence;

        const txToSave: Transaction = {
          ...candidate,
          isDuplicate,
          ...(matchedTxId ? { duplicateOf: matchedTxId } : {}),
          needsReview,
          status: needsReview ? "draft" : tx.status,
        };
        const newDocRef = txCollection.doc();
        t.set(newDocRef, txToSave);
        savedTxs.push({ ...txToSave, id: newDocRef.id });
      }

      const hasConfirmed = savedTxs.some((tx) => tx.status === "confirmed");
      return {
        data: hasConfirmed
          ? { ...current, transactions: [...current.transactions, ...savedTxs] }
          : null,
        result: { savedTxs, duplicateCount, lowConfidenceCount },
      };
    });
    const { savedTxs, duplicateCount, lowConfidenceCount } = result;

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

    const selectedIds = new Set(transactionIds);
    const txCollection = getUserRef(uid).collection("transactions");
    const {
      result: confirmedCount,
      summaries,
      latestScore,
    } = await changeUserData(uid, (current, t) => {
      let count = 0;
      const updated = current.transactions.map((tx): Transaction => {
        if (!tx.id || !selectedIds.has(tx.id)) return tx;
        count++;
        t.update(txCollection.doc(tx.id), {
          ...CONFIRMED,
          duplicateOf: FieldValue.delete(),
        });
        const { duplicateOf: _removed, ...rest } = tx;
        return { ...rest, ...CONFIRMED };
      });
      return { data: { ...current, transactions: updated }, result: count };
    });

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

    const txRef = getUserRef(uid).collection("transactions").doc(transactionId);
    const {
      result: transaction,
      summaries,
      latestScore,
    } = await changeUserData(uid, (current, t) => {
      const saved = findTransaction(current.transactions, transactionId);
      const updated: Transaction = {
        ...saved,
        ...changes,
        ...(changes.amount !== undefined
          ? { amount: Math.round(changes.amount) }
          : {}),
        ...(changes.status === "confirmed" ? CONFIRMED : {}),
      };
      if (changes.date !== undefined) {
        updated.monthKey = changes.date.slice(0, 7);
        delete updated.isDateGuessed;
      }
      if (changes.status === "confirmed") delete updated.duplicateOf;

      const { id: _id, ...data } = updated;
      t.set(txRef, data);
      return {
        data: {
          ...current,
          transactions: current.transactions.map((tx) =>
            tx.id === transactionId ? updated : tx
          ),
        },
        result: updated,
      };
    });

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

    const txCollection = getUserRef(uid).collection("transactions");
    const { summaries, latestScore } = await changeUserData(uid, (current, t) => {
      const deleted = findTransaction(current.transactions, transactionId);
      const remaining = current.transactions.filter((tx) => tx !== deleted);
      const relinked = new Map(
        relinkDuplicates(deleted, remaining).map((tx) => [tx.id, tx])
      );

      t.delete(txCollection.doc(transactionId));
      for (const { id, ...data } of relinked.values()) {
        if (id) t.set(txCollection.doc(id), data);
      }
      return {
        data: {
          ...current,
          transactions: remaining.map((tx) => relinked.get(tx.id) ?? tx),
        },
        result: null,
      };
    });

    res.json({
      message: "Transaksi berhasil dihapus.",
      deletedId: transactionId,
      summariesCount: summaries.length,
      latestScore,
    });
  })
);

export default router;
