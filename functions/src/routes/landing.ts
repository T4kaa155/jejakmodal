import { Router } from "express";
import { LANDING_DATA } from "../services/landing";

const router = Router();

// Tanpa login, jadi isinya tetap dan tidak pernah membaca data pengguna.
router.get("/public/landing", (_req, res) => {
  res.set("Cache-Control", "public, max-age=60").json(LANDING_DATA);
});

export default router;
