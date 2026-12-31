import { GeminiPart } from "./gemini";

export interface AiSource {
  files?: Array<{ mimeType: string; dataBase64: string }>;
  text?: string;
}

/** text di sini harus sudah disamarkan. */
export function toGeminiParts(
  files: AiSource["files"],
  text: string | undefined,
  task: string
): GeminiPart[] {
  const parts: GeminiPart[] = (files ?? []).map((file) => ({
    inlineData: { mimeType: file.mimeType, data: file.dataBase64 },
  }));
  parts.push({
    text:
      text === undefined
        ? `${task} dari gambar di atas.`
        : `${task} dari data berikut.\n<data>\n${text}\n</data>`,
  });
  return parts;
}

/**
 * Apakah kutipan AI ada di teks asli. AI boleh mengganti nama orang dengan [NAMA],
 * jadi penanda itu cocok dengan tulisan apa pun sampai 40 huruf.
 */
export function isQuoted(quote: string, original: string): boolean {
  const pieces = squash(quote).split("[nama]");
  if (pieces.every((piece) => piece.trim() === "")) return false;
  const pattern = pieces
    .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".{1,40}?");
  return new RegExp(pattern).test(squash(original));
}

/** Samakan huruf besar dan spasi, untuk mencocokkan kutipan dengan teks asli. */
export function squash(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}
