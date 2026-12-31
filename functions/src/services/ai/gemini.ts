const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-3.8-flash";
const TIMEOUT_MS = 55_000;

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface GeminiRequest {
  systemInstruction: string;
  parts: GeminiPart[];
  schema: object;
}

export type GenerateJson = (request: GeminiRequest) => Promise<unknown>;

export type AiErrorCode =
  | "RESOURCE_EXHAUSTED"
  | "UNAVAILABLE"
  | "UNREADABLE_INPUT";

export class AiError extends Error {
  code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface GeminiResponse {
  candidates?: Array<{
    finishReason?: string;
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
  promptFeedback?: { blockReason?: string };
}

const BUSY_MESSAGE = "Layanan AI sedang gangguan. Coba lagi sebentar lagi.";

/** Panggil Gemini dan kembalikan jawabannya sebagai JSON yang sudah di-parse. */
export const generateJson: GenerateJson = async (request) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("GEMINI_API_KEY belum diisi di environment.");
    throw new AiError("UNAVAILABLE", "Fitur AI belum diaktifkan di server.");
  }

  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  let res: Response;
  let raw: string;
  try {
    res = await fetch(`${API_BASE}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.systemInstruction }] },
        contents: [{ role: "user", parts: request.parts }],
        store: false,
        generationConfig: {
          responseFormat: {
            text: { mimeType: "APPLICATION_JSON", schema: request.schema },
          },
        },
      }),
    });
    raw = await res.text();
  } catch (err) {
    console.error("Gemini tidak bisa dihubungi:", (err as Error).name);
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE);
  }

  if (!res.ok) {
    // Catat status dan pesan error saja, jangan isi kiriman user.
    console.error("Gemini error:", res.status, raw.slice(0, 300));
    if (res.status === 429) {
      throw new AiError(
        "RESOURCE_EXHAUSTED",
        "Kuota AI sedang habis. Coba lagi nanti."
      );
    }
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE);
  }

  let parsed: GeminiResponse;
  try {
    parsed = JSON.parse(raw) as GeminiResponse;
  } catch {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE);
  }

  const candidate = parsed.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");

  if (candidate?.finishReason === "MAX_TOKENS") {
    throw new AiError(
      "UNREADABLE_INPUT",
      "Isi filenya terlalu panjang untuk dibaca sekaligus. Kirim sebagian dulu."
    );
  }
  if (!text) {
    console.error(
      "Gemini tidak memberi jawaban:",
      parsed.promptFeedback?.blockReason ?? candidate?.finishReason
    );
    throw new AiError(
      "UNREADABLE_INPUT",
      "AI tidak bisa membaca filenya. Coba foto ulang atau kirim file lain."
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE);
  }
};
