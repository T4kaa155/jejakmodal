import { GeminiPart } from "./gemini";

const MAX_NAME_LENGTH = 40;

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
  // Bukan regex: beberapa [NAMA] berurutan bikin regex-nya macet puluhan detik.
  const text = squash(original);
  const [first, ...rest] = pieces;
  let ends = new Set<number>();
  for (let at = text.indexOf(first); at !== -1; at = text.indexOf(first, at + 1)) {
    ends.add(at + first.length);
    if (at >= text.length) break;
  }
  for (const piece of rest) {
    const nextEnds = new Set<number>();
    for (const end of ends) {
      for (let gap = 1; gap <= MAX_NAME_LENGTH && end + gap <= text.length; gap++) {
        if (text.startsWith(piece, end + gap)) nextEnds.add(end + gap + piece.length);
      }
    }
    ends = nextEnds;
  }
  return ends.size > 0;
}

/** Samakan huruf besar dan spasi, untuk mencocokkan kutipan dengan teks asli. */
export function squash(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}
