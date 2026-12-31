import { Router } from "express";
import { getAuth } from "firebase-admin/auth";
import { getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { deleteCollectionDocs, recalculateUserFinancials } from "../store";
import { UserProfile } from "../types";
import { deleteAccountDataSchema, userProfileSchema } from "../validators";

const router = Router();

router.post(
  "/saveUserProfile",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const input = validateInput(userProfileSchema, req.body ?? {});

    const userRef = getUserRef(uid);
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
  })
);

router.post(
  "/deleteAccountData",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { deleteAuthUser } = validateInput(
      deleteAccountDataSchema,
      req.body ?? {}
    );

    const userRef = getUserRef(uid);
    const [
      deletedTransactions,
      deletedSummaries,
      deletedScores,
      deletedReviews,
      deletedPersonas,
      deletedIdeaTests,
      deletedAiAnswers,
    ] = await Promise.all([
      deleteCollectionDocs(userRef.collection("transactions")),
      deleteCollectionDocs(userRef.collection("monthly_summaries")),
      deleteCollectionDocs(userRef.collection("readiness_scores")),
      deleteCollectionDocs(userRef.collection("reviews")),
      deleteCollectionDocs(userRef.collection("personas")),
      deleteCollectionDocs(userRef.collection("idea_tests")),
      deleteCollectionDocs(userRef.collection("ai_answers")),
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
        aiAnswers: deletedAiAnswers,
        authUser: authDeleted,
      },
    });
  })
);

export default router;
