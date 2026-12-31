import { Router } from "express";
import { getAuth } from "firebase-admin/auth";
import { getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { changeUserData, deleteCollectionDocs } from "../store";
import { UserProfile } from "../types";
import { deleteAccountDataSchema, userProfileSchema } from "../validators";

const router = Router();

router.post(
  "/saveUserProfile",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const input = validateInput(userProfileSchema, req.body ?? {});

    const { result: profile, latestScore } = await changeUserData(
      uid,
      (current, t) => {
        const nowIso = new Date().toISOString();
        const targetPlafond = input.targetPlafond ?? current.profile?.targetPlafond;
        const targetTenorMonths =
          input.targetTenorMonths ?? current.profile?.targetTenorMonths;
        const saved: UserProfile = {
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
          createdAt: current.profile?.createdAt ?? nowIso,
          updatedAt: nowIso,
        };
        t.set(getUserRef(uid), saved);
        return { data: { ...current, profile: saved }, result: saved };
      }
    );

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
      deletedSuggestions,
    ] = await Promise.all([
      deleteCollectionDocs(userRef.collection("transactions")),
      deleteCollectionDocs(userRef.collection("monthly_summaries")),
      deleteCollectionDocs(userRef.collection("readiness_scores")),
      deleteCollectionDocs(userRef.collection("reviews")),
      deleteCollectionDocs(userRef.collection("personas")),
      deleteCollectionDocs(userRef.collection("idea_tests")),
      deleteCollectionDocs(userRef.collection("ai_answers")),
      deleteCollectionDocs(userRef.collection("idea_suggestions")),
      deleteCollectionDocs(userRef.collection("ai_usage")),
    ]);
    const profileSnap = await userRef.get();
    const deletedProfile = profileSnap.exists;
    if (deletedProfile) {
      await userRef.delete();
    }

    let authDeleted = false;
    if (deleteAuthUser) {
      try {
        await getAuth().deleteUser(uid);
      } catch (err) {
        // Sudah terhapus, misal tombolnya ditekan dua kali.
        if ((err as { code?: string }).code !== "auth/user-not-found") throw err;
      }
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
        ideaSuggestions: deletedSuggestions,
        authUser: authDeleted,
      },
    });
  })
);

export default router;
