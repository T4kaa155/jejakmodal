import { NextFunction, Request, RequestHandler, Response } from "express";
import { getAuth } from "firebase-admin/auth";
import { ApiError, handleError } from "./errors";

const MAX_MESSAGES = 5;

/** Bungkus isi endpoint, supaya semua error dibalas dengan format yang sama. */
export function handle(
  run: (req: Request, res: Response) => Promise<void>
): RequestHandler {
  return async (req, res) => {
    try {
      await run(req, res);
    } catch (err) {
      handleError(res, err);
    }
  };
}

export function validateInput<T>(
  schema: {
    safeParse: (input: unknown) =>
      | { success: true; data: T }
      | { success: false; error: { issues: Array<{ message: string }> } };
  },
  data: unknown
): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const messages = [...new Set(result.error.issues.map((i) => i.message))];
    const hidden = messages.length - MAX_MESSAGES;
    const shown = messages.slice(0, MAX_MESSAGES).join("; ");
    throw new ApiError(
      400,
      "INVALID_ARGUMENT",
      `Data tidak valid: ${shown}${hidden > 0 ? `; dan ${hidden} lainnya` : ""}`
    );
  }
  return result.data;
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new ApiError(
        401,
        "UNAUTHENTICATED",
        "Silakan login terlebih dahulu sebelum mengakses fitur ini."
      );
    }

    const idToken = authHeader.slice("Bearer ".length).trim();
    if (!idToken) {
      throw new ApiError(401, "UNAUTHENTICATED", "Token login tidak ditemukan.");
    }

    const decoded = await getAuth().verifyIdToken(idToken);
    res.locals.uid = decoded.uid;
    next();
  } catch (err) {
    if (err instanceof ApiError) {
      handleError(res, err);
      return;
    }

    res.status(401).json({
      error: {
        status: "UNAUTHENTICATED",
        message: "Token login tidak valid atau sudah kedaluwarsa.",
      },
    });
  }
}
