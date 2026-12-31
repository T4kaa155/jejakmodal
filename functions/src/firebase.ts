import { cert, getApps, initializeApp } from "firebase-admin/app";
import { DocumentReference, getFirestore } from "firebase-admin/firestore";

function initFirebase(): void {
  if (getApps().length > 0) return;

  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (rawServiceAccount) {
    const parsed = JSON.parse(rawServiceAccount);
    if (typeof parsed.private_key === "string") {
      parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    }
    initializeApp({
      credential: cert(parsed),
    });
    return;
  }

  initializeApp();
}

initFirebase();
export const db = getFirestore();

/** Semua data satu user disimpan di bawah dokumen ini. */
export function getUserRef(uid: string): DocumentReference {
  return db.collection("users").doc(uid);
}
