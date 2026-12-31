import { Router } from "express";
import { getCurrentMonthKeyWib, getTodayWib } from "../dates";
import { ApiError } from "../errors";
import { getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { tellMonthStory } from "../services/ai/month-story";
import { createSavedAi } from "../services/ai/saved-answers";
import { adviseScore } from "../services/ai/score-advice";
import { simulateKur as runKurSimulation } from "../services/kur";
import { compareMonth, pickMonth } from "../services/month-facts";
import { planScoreActions } from "../services/score-plan";
import {
  changeUserData,
  getRecentNetProfit,
  getSavedProfile,
  getTransactions,
  recalculateUserFinancials,
} from "../store";
import {
  MonthlySummary,
  MonthStory,
  ReadinessScore,
  ScoreAdvice,
  UserProfile,
} from "../types";
import {
  explainScoreSchema,
  simulateKurSchema,
  summarizeMonthSchema,
} from "../validators";

const router = Router();

const getDashboard = handle(async (_req, res) => {
  const uid = String(res.locals.uid);
  const userRef = getUserRef(uid);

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
});
router.get("/getDashboardSummary", requireAuth, getDashboard);
router.post("/getDashboardSummary", requireAuth, getDashboard);

router.post(
  "/simulateKur",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { targetPlafond, tenorMonths, bankName, saveAsTarget } = validateInput(
      simulateKurSchema,
      req.body ?? {}
    );

    const avgNetProfit = (await getRecentNetProfit(uid)) ?? 0;
    const result = runKurSimulation(
      targetPlafond,
      tenorMonths,
      avgNetProfit,
      bankName
    );

    if (saveAsTarget) {
      const { latestScore } = await changeUserData(uid, (current, t) => {
        if (!current.profile) {
          throw new ApiError(
            400,
            "INVALID_ARGUMENT",
            "Lengkapi profil usaha terlebih dahulu sebelum menyimpan target pinjaman."
          );
        }
        const target = {
          targetPlafond,
          targetTenorMonths: tenorMonths,
          updatedAt: new Date().toISOString(),
        };
        t.update(getUserRef(uid), target);
        const profile = { ...current.profile, ...target };
        return { data: { ...current, profile }, result: null };
      });
      res.json({
        ...result,
        savedAsTarget: true,
        latestScore,
      });
      return;
    }

    res.json(result);
  })
);

// Skor dan poinnya dihitung kode. AI cuma menjelaskannya.
router.post(
  "/explainScore",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { forceNew } = validateInput(explainScoreSchema, req.body ?? {});

    const userRef = getUserRef(uid);
    const [profileSnap, summariesSnap] = await Promise.all([
      userRef.get(),
      userRef.collection("monthly_summaries").orderBy("monthKey").get(),
    ]);
    if (!profileSnap.exists) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Lengkapi profil usaha dulu supaya skornya bisa dihitung."
      );
    }

    const profile = profileSnap.data() as UserProfile;
    const plan = planScoreActions(
      profile,
      summariesSnap.docs.map((doc) => doc.data() as MonthlySummary),
      getCurrentMonthKeyWib()
    );
    const ai = createSavedAi(uid, forceNew);
    const advice = await adviseScore(
      plan,
      profile.businessCategory,
      ai.generateJson
    );
    await ai.save();

    const result: ScoreAdvice = {
      totalScore: plan.score.totalScore,
      categoryLabel: plan.score.categoryLabel,
      nextCategory: plan.nextCategory,
      potentialScore: plan.potentialScore,
      ...advice,
    };
    res.json({ ...result, isReused: ai.isReused() });
  })
);

// Angka dan sorotannya dihitung kode. AI cuma menceritakannya.
router.post(
  "/summarizeMonth",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const input = validateInput(summarizeMonthSchema, req.body ?? {});

    const today = getTodayWib();
    const [profile, transactions] = await Promise.all([
      getSavedProfile(uid),
      getTransactions(uid),
    ]);
    const monthKey = input.monthKey ?? pickMonth(transactions, today);
    const facts = monthKey ? compareMonth(transactions, monthKey, today) : null;
    if (!facts || facts.current.txCount === 0) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ada transaksi yang sudah dicek di bulan yang dipilih."
      );
    }

    const ai = createSavedAi(uid, input.forceNew);
    const story = await tellMonthStory(
      facts,
      profile?.businessCategory ?? "UMKM",
      ai.generateJson
    );
    await ai.save();

    const result: MonthStory = { ...facts, ...story };
    res.json({ ...result, isReused: ai.isReused() });
  })
);

export default router;
