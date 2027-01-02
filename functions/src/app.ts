import cors from "cors";
import express, { NextFunction, Request, Response, Router } from "express";
import customersRouter from "./routes/customers";
import financeRouter from "./routes/finance";
import landingRouter from "./routes/landing";
import profileRouter from "./routes/profile";
import { handleError } from "./errors";
import transactionsRouter from "./routes/transactions";
import { safeTextReviver } from "./text";

export const app = express();
app.use(cors({ origin: true, exposedHeaders: ["Retry-After"] }));
app.use(express.json({ limit: "2mb", reviver: safeTextReviver }));

const router = Router();

router.get(["/", "/health"], (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "JejakModal Backend API",
    timestamp: new Date().toISOString(),
  });
});
router.use(landingRouter, profileRouter, transactionsRouter, financeRouter, customersRouter);

app.use("/", router);
app.use("/api", router);
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: { status: "NOT_FOUND", message: "Endpoint tidak ditemukan." },
  });
});

// Error sebelum masuk endpoint, misal body rusak. Tanpa ini Express membalas HTML.
app.use(
  (
    err: Error & { type?: string; status?: number },
    _req: Request,
    res: Response,
    next: NextFunction
  ) => {
    if (res.headersSent) {
      next(err);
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
    if (err.status !== undefined && err.status >= 400 && err.status < 500) {
      res.status(400).json({
        error: {
          status: "INVALID_ARGUMENT",
          message: "Format JSON pada body request tidak valid.",
        },
      });
      return;
    }
    handleError(res, err);
  }
);

export default app;
