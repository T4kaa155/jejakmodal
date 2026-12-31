import { Response } from "express";
import { AiError, AiErrorCode } from "./services/ai/gemini";

export class ApiError extends Error {
  httpStatus: number;
  code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

const AI_HTTP_STATUS: Record<AiErrorCode, number> = {
  UNREADABLE_INPUT: 422,
  RESOURCE_EXHAUSTED: 429,
  UNAVAILABLE: 503,
};

export function handleError(res: Response, err: unknown): void {
  if (err instanceof AiError) {
    const { retryAfterSeconds } = err;
    if (retryAfterSeconds !== undefined) {
      res.set("Retry-After", String(retryAfterSeconds));
    }
    res.status(AI_HTTP_STATUS[err.code]).json({
      error: {
        status: err.code,
        message: err.message,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      },
    });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.httpStatus).json({
      error: { status: err.code, message: err.message },
    });
    return;
  }

  console.error("Server error:", err);
  res.status(500).json({
    error: {
      status: "INTERNAL",
      message: "Terjadi kesalahan pada server.",
    },
  });
}
