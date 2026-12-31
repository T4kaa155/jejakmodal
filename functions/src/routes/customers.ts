import { Router } from "express";
import { getTodayWib } from "../dates";
import { ApiError } from "../errors";
import { db, getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { generateJson } from "../services/ai/gemini";
import { testIdea } from "../services/ai/ideas";
import { buildPersonas, MIN_REVIEWS } from "../services/ai/personas";
import { extractReviews } from "../services/ai/reviews";
import { calculateIdeaFinance } from "../services/finance";
import { getLatestReviews, getOwnerNames, getRecentNetProfit } from "../store";
import { IdeaTest, PersonaSet, Review } from "../types";
import { importReviewsSchema, testIdeaSchema } from "../validators";

const router = Router();

router.post(
  "/importReviews",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const input = validateInput(importReviewsSchema, req.body ?? {});

    const ownerNames =
      input.source === "wa_chat" ? await getOwnerNames(uid) : [];
    const { reviews, warnings } = await extractReviews(
      input,
      { today: getTodayWib(), ownerNames },
      generateJson
    );

    const collection = getUserRef(uid).collection("reviews");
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
  })
);

router.post(
  "/buildPersonas",
  requireAuth,
  handle(async (_req, res) => {
    const uid = String(res.locals.uid);
    const reviews = await getLatestReviews(uid);
    if (reviews.length < MIN_REVIEWS) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        `Butuh minimal ${MIN_REVIEWS} ulasan, sekarang baru ada ${reviews.length}.`
      );
    }

    const result: PersonaSet = {
      ...(await buildPersonas(reviews, generateJson)),
      createdAt: new Date().toISOString(),
    };
    await getUserRef(uid).collection("personas").doc("latest").set(result);
    res.json(result);
  })
);

router.post(
  "/testIdea",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const idea = validateInput(testIdeaSchema, req.body ?? {});

    const userRef = getUserRef(uid);
    const [personaSnap, reviews] = await Promise.all([
      userRef.collection("personas").doc("latest").get(),
      getLatestReviews(uid),
    ]);
    if (!personaSnap.exists) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ada persona. Kumpulkan ulasan dan buat persona dulu."
      );
    }

    const [reaction, averageNetProfit] = await Promise.all([
      testIdea(idea, personaSnap.data() as PersonaSet, reviews, generateJson),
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
  })
);

export default router;
