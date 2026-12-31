import { isDeepStrictEqual } from "node:util";
import { Router } from "express";
import { getTodayWib } from "../dates";
import { ApiError } from "../errors";
import { db, getUserRef } from "../firebase";
import { handle, requireAuth, validateInput } from "../middleware";
import { IdeaHistory, suggestIdeas } from "../services/ai/idea-finder";
import { findReusableTest, testIdea } from "../services/ai/ideas";
import { askPersona } from "../services/ai/persona-chat";
import { createPromo } from "../services/ai/promo";
import { buildPersonas, MIN_REVIEWS } from "../services/ai/personas";
import { extractReviews } from "../services/ai/reviews";
import { createSavedAi } from "../services/ai/saved-answers";
import { createUserAi } from "../services/ai/user-ai";
import { calculateIdeaFinance } from "../services/finance";
import { compareRealSales } from "../services/real-result";
import {
  getLatestReviews,
  getOwnerNames,
  getRecentNetProfit,
  getSavedProfile,
  getTransactions,
} from "../store";
import {
  IdeaSuggestions,
  IdeaTest,
  PersonaAnswer,
  PersonaSet,
  PromoSet,
  RealResult,
  Review,
} from "../types";
import {
  askPersonaSchema,
  buildPersonasSchema,
  compareRealSalesSchema,
  createPromoSchema,
  importReviewsSchema,
  suggestIdeasSchema,
  testIdeaSchema,
} from "../validators";

const router = Router();

const MAX_PREVIOUS_IDEAS = 20;

router.post(
  "/importReviews",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { forceNew, ...input } = validateInput(
      importReviewsSchema,
      req.body ?? {}
    );

    const ownerNames =
      input.source === "wa_chat" ? await getOwnerNames(uid) : [];
    const ai = createSavedAi(uid, forceNew);
    const { reviews, warnings } = await extractReviews(
      input,
      { today: getTodayWib(), ownerNames },
      ai.generateJson
    );
    await ai.save();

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
      isReused: ai.isReused(),
    });
  })
);

router.post(
  "/buildPersonas",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { forceNew } = validateInput(buildPersonasSchema, req.body ?? {});
    const reviews = await getLatestReviews(uid);
    if (reviews.length < MIN_REVIEWS) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        `Butuh minimal ${MIN_REVIEWS} ulasan, sekarang baru ada ${reviews.length}.`
      );
    }

    const ai = createSavedAi(uid, forceNew);
    const built = await buildPersonas(reviews, ai.generateJson);
    await ai.save();

    const personaRef = getUserRef(uid).collection("personas").doc("latest");
    if (ai.isReused()) {
      // createdAt tidak diganti kalau isinya sama, supaya hasil Ruang Uji tetap berlaku.
      const saved = (await personaRef.get()).data() as PersonaSet | undefined;
      if (saved && isDeepStrictEqual({ ...built, createdAt: saved.createdAt }, saved)) {
        res.json({ ...saved, isReused: true });
        return;
      }
    }

    const result: PersonaSet = { ...built, createdAt: new Date().toISOString() };
    await personaRef.set(result);
    res.json({ ...result, isReused: ai.isReused() });
  })
);

router.post(
  "/askPersona",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { personaId, question, forceNew } = validateInput(
      askPersonaSchema,
      req.body ?? {}
    );

    const personaSnap = await getUserRef(uid)
      .collection("personas")
      .doc("latest")
      .get();
    if (!personaSnap.exists) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ada persona. Kumpulkan ulasan dan buat persona dulu."
      );
    }
    const persona = (personaSnap.data() as PersonaSet).personas.find(
      ({ id }) => id === personaId
    );
    if (!persona) {
      throw new ApiError(404, "NOT_FOUND", "Persona tidak ditemukan.");
    }

    const ai = createSavedAi(uid, forceNew);
    const answer = await askPersona(
      persona,
      await getLatestReviews(uid),
      question,
      ai.generateJson
    );
    await ai.save();

    const result: PersonaAnswer = {
      personaId,
      name: persona.name,
      question,
      ...answer,
    };
    res.json({ ...result, isReused: ai.isReused() });
  })
);

router.post(
  "/suggestIdeas",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { forceNew } = validateInput(suggestIdeasSchema, req.body ?? {});

    const userRef = getUserRef(uid);
    const savedRef = userRef.collection("idea_suggestions").doc("latest");
    const [personaSnap, savedSnap] = await Promise.all([
      userRef.collection("personas").doc("latest").get(),
      savedRef.get(),
    ]);
    if (!personaSnap.exists) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ada persona. Kumpulkan ulasan dan buat persona dulu."
      );
    }

    const personaSet = personaSnap.data() as PersonaSet;
    const saved = savedSnap.data() as IdeaSuggestions | undefined;
    if (saved && !forceNew && saved.personasCreatedAt === personaSet.createdAt) {
      const { previousIdeas: _hidden, ...suggestions } = saved;
      res.json({ ...suggestions, isReused: true });
      return;
    }

    const [reviews, testsSnap] = await Promise.all([
      getLatestReviews(uid),
      userRef.collection("idea_tests").orderBy("createdAt", "desc").limit(20).get(),
    ]);
    const previousIdeas = [
      ...(saved?.ideas ?? []).map(({ idea }) => idea),
      ...(saved?.previousIdeas ?? []),
    ].slice(0, MAX_PREVIOUS_IDEAS);
    const history: IdeaHistory = [
      ...previousIdeas.map((idea) => ({ idea })),
      ...testsSnap.docs.map((doc) => doc.data() as IdeaTest),
    ];
    const ideas = await suggestIdeas(
      personaSet,
      reviews,
      history,
      createUserAi(uid)
    );
    if (ideas.length === 0) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ketemu ide baru. Coba lagi, atau kumpulkan ulasan baru lalu buat ulang persona."
      );
    }
    const result: Omit<IdeaSuggestions, "previousIdeas"> = {
      ideas,
      personasCreatedAt: personaSet.createdAt,
      createdAt: new Date().toISOString(),
    };
    await savedRef.set({ ...result, previousIdeas });
    res.json({ ...result, isReused: false });
  })
);

router.post(
  "/testIdea",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { forceNew, ...idea } = validateInput(testIdeaSchema, req.body ?? {});

    // Dicatat sebelum persona dibaca: kalau persona dibuat ulang selagi AI menjawab,
    // hasil uji ini harus terhitung lebih lama dari persona barunya.
    const startedAt = new Date().toISOString();
    const userRef = getUserRef(uid);
    const [personaSnap, reviews, testsSnap] = await Promise.all([
      userRef.collection("personas").doc("latest").get(),
      getLatestReviews(uid),
      userRef.collection("idea_tests").get(),
    ]);
    if (!personaSnap.exists) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Belum ada persona. Kumpulkan ulasan dan buat persona dulu."
      );
    }

    const personaSet = personaSnap.data() as PersonaSet;
    const savedTests = testsSnap.docs.map((doc) => doc.data() as IdeaTest);
    const reusable = findReusableTest(idea, savedTests, personaSet.createdAt);
    const finance = calculateIdeaFinance(
      await getRecentNetProfit(uid),
      idea.currentPrice,
      idea.newPrice
    );
    if (reusable && !forceNew) {
      res.json({ ...reusable, finance, isReused: true });
      return;
    }

    const reaction = await testIdea(
      idea,
      personaSet,
      reviews,
      createUserAi(uid),
      savedTests
    );
    const testRef = userRef.collection("idea_tests").doc();
    const result: IdeaTest = {
      testId: testRef.id,
      idea,
      ...reaction,
      finance,
      createdAt: startedAt,
    };
    await testRef.set(result);
    res.json({ ...result, isReused: false });
  })
);

router.post(
  "/createPromo",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { testId, channel, forceNew } = validateInput(
      createPromoSchema,
      req.body ?? {}
    );

    const userRef = getUserRef(uid);
    const testRef = userRef.collection("idea_tests").doc(testId);
    const [testSnap, personaSnap, profile] = await Promise.all([
      testRef.get(),
      userRef.collection("personas").doc("latest").get(),
      getSavedProfile(uid),
    ]);
    if (!testSnap.exists) {
      throw new ApiError(404, "NOT_FOUND", "Hasil Ruang Uji tidak ditemukan.");
    }

    const ideaTest = testSnap.data() as IdeaTest;
    if (ideaTest.verdict === "stop") {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Ide ini diperkirakan bikin banyak pembeli pindah. Ubah idenya, lalu uji lagi."
      );
    }
    // ID persona dipakai ulang tiap dibuat, jadi hasil uji lama bisa menunjuk kelompok lain.
    const personaSet = personaSnap.data() as PersonaSet | undefined;
    if (!personaSet || personaSet.createdAt > ideaTest.createdAt) {
      throw new ApiError(
        400,
        "FAILED_PRECONDITION",
        "Personanya sudah diperbarui sejak ide ini diuji. Uji idenya sekali lagi."
      );
    }

    const ai = createSavedAi(uid, forceNew);
    const result: PromoSet = {
      ...(await createPromo(
        ideaTest,
        personaSet,
        { channel, businessName: profile?.businessName },
        ai.generateJson
      )),
      createdAt: new Date().toISOString(),
    };
    await ai.save();
    await testRef.update({ [`promos.${channel}`]: result });
    res.json({ testId, channel, ...result, isReused: ai.isReused() });
  })
);

// Uji Nyata: tebakan Ruang Uji dibandingkan dengan penjualan yang tercatat.
router.post(
  "/compareRealSales",
  requireAuth,
  handle(async (req, res) => {
    const uid = String(res.locals.uid);
    const { testId, startDate } = validateInput(
      compareRealSalesSchema,
      req.body ?? {}
    );

    const testRef = getUserRef(uid).collection("idea_tests").doc(testId);
    const [testSnap, transactions] = await Promise.all([
      testRef.get(),
      getTransactions(uid),
    ]);
    if (!testSnap.exists) {
      throw new ApiError(404, "NOT_FOUND", "Hasil Ruang Uji tidak ditemukan.");
    }

    const realResult: RealResult = {
      ...compareRealSales(
        testSnap.data() as IdeaTest,
        transactions,
        startDate,
        getTodayWib()
      ),
      createdAt: new Date().toISOString(),
    };
    await testRef.update({ realResult });
    res.json({ testId, ...realResult });
  })
);

export default router;
