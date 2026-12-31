const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-3.8-flash";
const DEFAULT_FAST_MODEL = "gemini-3.5-flash-lite";
// Gemini kadang macet. Lewat 12 detik model satunya ikut dipanggil, lalu dipakai
// jawaban yang selesai duluan.
const BACKUP_DELAY_MS = 12_000;
const TOTAL_TIMEOUT_MS = 55_000;

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface GeminiRequest {
  systemInstruction: string;
  parts: GeminiPart[];
  schema: object;
  /** read: menyalin data, model cepat dulu. think: menyimpulkan, model pintar dulu. */
  task: "read" | "think";
}

export type GenerateJson = (request: GeminiRequest) => Promise<unknown>;

export type AiErrorCode =
  | "RESOURCE_EXHAUSTED"
  | "UNAVAILABLE"
  | "UNREADABLE_INPUT";

export class AiError extends Error {
  code: AiErrorCode;
  /** Mengulang ke model lain tidak akan membantu. */
  isFinal: boolean;

  /** Untuk log server, tidak dikirim ke user. */
  detail?: string;

  constructor(
    code: AiErrorCode,
    message: string,
    isFinal = false,
    detail?: string
  ) {
    super(message);
    this.code = code;
    this.isFinal = isFinal;
    this.detail = detail;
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

async function callModel(
  model: string,
  apiKey: string,
  body: string,
  signal: AbortSignal
): Promise<unknown> {
  let res: Response;
  let raw: string;
  try {
    res = await fetch(`${API_BASE}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal,
      body,
    });
    raw = await res.text();
  } catch (err) {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, false, (err as Error).name);
  }

  if (!res.ok) {
    // Catat status dan pesan error saja, jangan isi kiriman user.
    const detail = `${res.status} ${raw.slice(0, 300)}`;
    if (res.status === 429) {
      throw new AiError(
        "RESOURCE_EXHAUSTED",
        "Kuota AI sedang habis. Coba lagi nanti.",
        false,
        detail
      );
    }
    const isRequestRejected = [400, 401, 403].includes(res.status);
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, isRequestRejected, detail);
  }

  let parsed: GeminiResponse;
  try {
    parsed = JSON.parse(raw) as GeminiResponse;
  } catch {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, false, "balasan bukan JSON");
  }

  const candidate = parsed.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");

  if (candidate?.finishReason === "MAX_TOKENS") {
    throw new AiError(
      "UNREADABLE_INPUT",
      "Isi filenya terlalu panjang untuk dibaca sekaligus. Kirim sebagian dulu.",
      true,
      "MAX_TOKENS"
    );
  }
  if (!text) {
    throw new AiError(
      "UNREADABLE_INPUT",
      "AI tidak bisa membaca filenya. Coba foto ulang atau kirim file lain.",
      true,
      `kosong: ${parsed.promptFeedback?.blockReason ?? candidate?.finishReason}`
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, false, "jawaban bukan JSON");
  }
}

/** Panggil Gemini dan kembalikan jawabannya sebagai JSON yang sudah di-parse. */
export const generateJson: GenerateJson = async (request) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("GEMINI_API_KEY belum diisi di environment.");
    throw new AiError("UNAVAILABLE", "Fitur AI belum diaktifkan di server.");
  }

  const smartModel = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const fastModel = process.env.GEMINI_FAST_MODEL || DEFAULT_FAST_MODEL;
  const isReading = request.task === "read";
  const mainModel = isReading ? fastModel : smartModel;
  const backupModel = isReading ? smartModel : fastModel;
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: request.systemInstruction }] },
    contents: [{ role: "user", parts: request.parts }],
    store: false,
    generationConfig: {
      responseFormat: {
        text: { mimeType: "APPLICATION_JSON", schema: request.schema },
      },
      ...(isReading ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
    },
  });

  return new Promise<unknown>((resolve, reject) => {
    const controller = new AbortController();
    const startedAt = Date.now();
    let isSettled = false;
    let isBackupStarted = false;
    let running = 0;
    let mainError: unknown;

    const getSeconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);

    const settle = (finish: () => void) => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(backupTimer);
      clearTimeout(deadline);
      controller.abort();
      finish();
    };

    const start = (model: string, isMain: boolean) => {
      running++;
      callModel(model, apiKey, body, controller.signal).then(
        (answer) =>
          settle(() => {
            console.log(`Gemini ${model} menjawab di detik ${getSeconds()}`);
            resolve(answer);
          }),
        (err) => {
          running--;
          // Yang kalah cepat dibatalkan sendiri, jadi bukan masalah.
          if (isSettled) return;
          console.error(
            `Gemini ${model} gagal di detik ${getSeconds()}:`,
            err.detail ?? err
          );
          if (isMain) mainError = err;
          if (isMain && err.isFinal) return settle(() => reject(err));
          startBackup();
          if (running === 0) settle(() => reject(mainError ?? err));
        }
      );
    };

    const startBackup = () => {
      if (isSettled || isBackupStarted || controller.signal.aborted) return;
      isBackupStarted = true;
      clearTimeout(backupTimer);
      start(backupModel, false);
    };

    const backupTimer = setTimeout(startBackup, BACKUP_DELAY_MS);
    const deadline = setTimeout(
      () => controller.abort(new DOMException("Kelamaan", "TimeoutError")),
      TOTAL_TIMEOUT_MS
    );
    start(mainModel, true);
  });
};
