import { safeTextReviver } from "../../text";

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
// Urutannya penting: 3.8 Flash sering macet dan kuota gratisnya cepat habis.
const DEFAULT_BACKUP_MODELS = `${DEFAULT_MODEL},gemini-3.1-flash-lite,gemini-3.8-flash`;
// Tiap 12 detik tanpa jawaban, model cadangan berikutnya ikut dipanggil,
// lalu dipakai jawaban yang selesai duluan.
const BACKUP_DELAY_MS = 12_000;
const TOTAL_TIMEOUT_MS = 55_000;
const BUSY_WAIT_SECONDS = 60;

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface GeminiRequest {
  systemInstruction: string;
  parts: GeminiPart[];
  schema: object;
  /** read: menyalin data, cukup berpikir singkat. think: menyimpulkan. */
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
  /** Kosong kalau menunggu tidak akan membantu. */
  retryAfterSeconds?: number;

  constructor(
    code: AiErrorCode,
    message: string,
    options: { isFinal?: boolean; detail?: string; retryAfterSeconds?: number } = {}
  ) {
    super(message);
    this.code = code;
    this.isFinal = options.isFinal ?? false;
    this.detail = options.detail;
    this.retryAfterSeconds = options.retryAfterSeconds;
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

/** Batas kuota yang kena, misal per hari atau per menit. */
function describeQuota(raw: string): string {
  const limits = [...raw.matchAll(/"quota(?:Id|Value)":\s*"([^"]+)"/g)].map(
    (match) => match[1]
  );
  return limits.length > 0 ? limits.join(" ") : raw.slice(0, 300);
}

/** Kuota harian Gemini pulih tengah malam waktu Pasifik. */
function getSecondsUntilDailyReset(now: Date): number {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const [hours, minutes, seconds] = time.split(":").map(Number);
  return 86_400 - (hours * 3600 + minutes * 60 + seconds);
}

function describeWibTime(time: Date): string {
  const wib = (date: Date) => new Date(date.getTime() + 7 * 3_600_000).toISOString();
  const isToday = wib(time).slice(0, 10) === wib(new Date()).slice(0, 10);
  const clock = wib(time).slice(11, 16).replace(":", ".");
  return `${isToday ? "hari ini" : "besok"} jam ${clock} WIB`;
}

function createQuotaError(seconds: number, isDaily: boolean, detail?: string): AiError {
  const message = isDaily
    ? `Kuota AI hari ini sudah habis. Coba lagi ${describeWibTime(new Date(Date.now() + seconds * 1000))}.`
    : `AI sedang ramai dipakai. Coba lagi ${seconds} detik lagi.`;
  return new AiError("RESOURCE_EXHAUSTED", message, {
    detail,
    retryAfterSeconds: seconds,
  });
}

/** Model yang kuotanya habis dilewati dulu sampai waktunya pulih. */
const exhaustedModels = new Map<string, { until: number; isDaily: boolean }>();

function readQuotaError(model: string, raw: string): AiError {
  const detail = `429 ${describeQuota(raw)}`;
  const isDaily = /"quotaId":\s*"[^"]*PerDay/i.test(raw);
  const delay = /"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(raw);
  const seconds = isDaily
    ? getSecondsUntilDailyReset(new Date())
    : delay
      ? Math.max(1, Math.ceil(Number(delay[1])))
      : BUSY_WAIT_SECONDS;
  if (isDaily || delay) {
    exhaustedModels.set(model, { until: Date.now() + seconds * 1000, isDaily });
  }
  return createQuotaError(seconds, isDaily, detail);
}

/** null kalau modelnya boleh dipakai. */
function getExhaustedError(model: string): AiError | null {
  const saved = exhaustedModels.get(model);
  if (!saved) return null;
  const seconds = Math.ceil((saved.until - Date.now()) / 1000);
  if (seconds > 0) return createQuotaError(seconds, saved.isDaily);
  exhaustedModels.delete(model);
  return null;
}

/** Error dari model yang paling cepat bisa dicoba lagi. */
function pickSoonest(errors: AiError[]): AiError {
  const wait = (error: AiError) => error.retryAfterSeconds ?? Infinity;
  return errors.reduce((best, error) => (wait(error) < wait(best) ? error : best));
}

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
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, {
      detail: (err as Error).name,
      retryAfterSeconds: BUSY_WAIT_SECONDS,
    });
  }

  if (!res.ok) {
    // Catat status dan pesan error saja, jangan isi kiriman user.
    const detail = `${res.status} ${raw.slice(0, 300)}`;
    if (res.status === 429) throw readQuotaError(model, raw);
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, {
      isFinal: res.status === 401 || res.status === 403,
      detail,
      ...(res.status >= 500 ? { retryAfterSeconds: BUSY_WAIT_SECONDS } : {}),
    });
  }

  let parsed: GeminiResponse;
  try {
    parsed = JSON.parse(raw) as GeminiResponse;
  } catch {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, {
      detail: "balasan bukan JSON",
      retryAfterSeconds: BUSY_WAIT_SECONDS,
    });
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
      { isFinal: true, detail: "MAX_TOKENS" }
    );
  }
  if (!text) {
    throw new AiError(
      "UNREADABLE_INPUT",
      "AI tidak bisa membaca filenya. Coba foto ulang atau kirim file lain.",
      {
        isFinal: true,
        detail: `kosong: ${parsed.promptFeedback?.blockReason ?? candidate?.finishReason}`,
      }
    );
  }

  try {
    return JSON.parse(text, safeTextReviver);
  } catch {
    throw new AiError("UNAVAILABLE", BUSY_MESSAGE, {
      detail: "jawaban bukan JSON",
      retryAfterSeconds: BUSY_WAIT_SECONDS,
    });
  }
}

/** Panggil Gemini dan kembalikan jawabannya sebagai JSON yang sudah di-parse. */
export const generateJson: GenerateJson = async (request) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("GEMINI_API_KEY belum diisi di environment.");
    throw new AiError("UNAVAILABLE", "Fitur AI belum diaktifkan di server.");
  }

  const models = [
    process.env.GEMINI_MODEL || DEFAULT_MODEL,
    ...(process.env.GEMINI_BACKUP_MODEL || DEFAULT_BACKUP_MODELS).split(","),
  ]
    .map((model) => model.trim())
    .filter((model, index, all) => model && all.indexOf(model) === index);
  const errors: AiError[] = [];
  const queue = models.filter((model) => {
    const error = getExhaustedError(model);
    if (error) errors.push(error);
    return !error;
  });
  if (queue.length === 0) throw pickSoonest(errors);

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: request.systemInstruction }] },
    contents: [{ role: "user", parts: request.parts }],
    store: false,
    generationConfig: {
      responseFormat: {
        text: { mimeType: "APPLICATION_JSON", schema: request.schema },
      },
      thinkingConfig: {
        thinkingLevel: request.task === "read" ? "LOW" : "MEDIUM",
      },
    },
  });

  return new Promise<unknown>((resolve, reject) => {
    const controller = new AbortController();
    const startedAt = Date.now();
    let isSettled = false;
    let running = 0;
    let backupTimer: NodeJS.Timeout | undefined;

    const getSeconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);

    const settle = (finish: () => void) => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(backupTimer);
      clearTimeout(deadline);
      controller.abort();
      finish();
    };

    const startNext = () => {
      clearTimeout(backupTimer);
      if (isSettled || controller.signal.aborted) return;
      const model = queue.shift();
      if (!model) return;
      const isMain = model === models[0];
      if (queue.length > 0) backupTimer = setTimeout(startNext, BACKUP_DELAY_MS);

      running++;
      callModel(model, apiKey, body, controller.signal).then(
        (answer) =>
          settle(() => {
            console.log(`Gemini ${model} menjawab di detik ${getSeconds()}`);
            resolve(answer);
          }),
        (err: AiError) => {
          running--;
          // Yang kalah cepat dibatalkan sendiri, jadi bukan masalah.
          if (isSettled) return;
          console.error(
            `Gemini ${model} gagal di detik ${getSeconds()}:`,
            err.detail ?? err
          );
          errors.push(err);
          if (isMain && err.isFinal) return settle(() => reject(err));
          startNext();
          if (running === 0) settle(() => reject(pickSoonest(errors)));
        }
      );
    };

    const deadline = setTimeout(
      () => controller.abort(new DOMException("Kelamaan", "TimeoutError")),
      TOTAL_TIMEOUT_MS
    );
    startNext();
  });
};

/** Untuk permintaan tanpa file: pesan "foto ulang" tidak cocok di sini. */
export async function generateFromData(
  generateJson: GenerateJson,
  request: GeminiRequest,
  failMessage: string
): Promise<unknown> {
  try {
    return await generateJson(request);
  } catch (err) {
    if (err instanceof AiError && err.code === "UNREADABLE_INPUT") {
      throw new AiError("UNAVAILABLE", failMessage);
    }
    throw err;
  }
}
