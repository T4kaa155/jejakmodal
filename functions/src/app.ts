import cors from "cors";
import express, { NextFunction, Request, Response, Router } from "express";
import customersRouter from "./routes/customers";
import financeRouter from "./routes/finance";
import profileRouter from "./routes/profile";
import transactionsRouter from "./routes/transactions";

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
    if (err.type === "entity.too.large") {
      res.status(413).json({
        error: {
          status: "PAYLOAD_TOO_LARGE",
          message: "File terlalu besar. Kecilkan foto atau kirim sebagian dulu.",
        },
      });
      return;
    }
    next(err);
  }
);

const router = Router();

router.get(["/", "/health"], (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "JejakModal Backend API",
    timestamp: new Date().toISOString(),
  });
});
router.use(profileRouter, transactionsRouter, financeRouter, customersRouter);

app.use("/", router);
app.use("/api", router);
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: { status: "NOT_FOUND", message: "Endpoint tidak ditemukan." },
  });
});

export default app;
