import { NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import type { UserRecord } from "firebase-admin/auth";
import { getAdminAuth, getAdminDb } from "@/lib/firebase/admin";
import { normalizeMemberEmail } from "@/lib/memberAuthSync";

export const runtime = "nodejs";

const LOG_COLLECTION = "authPasswordResetRequests";
const THROTTLE_MS = 2 * 60 * 1000;

type ResetStatus = "sent" | "no_account" | "throttled" | "error";

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: string }).code ?? "")
    : "";
}

function isEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveOrigin(request: Request) {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL;
  const originHeader = request.headers.get("origin");
  if (originHeader) return originHeader;
  return new URL(request.url).origin;
}

type ResolvedAccount = { user: UserRecord | null; memberId: string | null };

async function findMemberIdForUid(uid: string) {
  const db = getAdminDb();
  const accessSnap = await db.collection("memberAccess").doc(uid).get();
  const accessMemberId = String(accessSnap.data()?.memberId ?? "").trim();
  if (accessMemberId) return accessMemberId;
  const byUid = await db.collection("members").where("auth.uid", "==", uid).limit(1).get();
  if (byUid.docs[0]) return byUid.docs[0].id;
  const direct = await db.collection("members").doc(uid).get();
  return direct.exists ? direct.id : null;
}

async function findAccount(email: string): Promise<ResolvedAccount> {
  const auth = getAdminAuth();
  try {
    const user = await auth.getUserByEmail(email);
    const memberId = await findMemberIdForUid(user.uid).catch(() => null);
    return { user, memberId };
  } catch (error) {
    if (errorCode(error) !== "auth/user-not-found") throw error;
  }

  // Adresse secondaire : on retrouve le compte de connexion via la fiche adhérent.
  const db = getAdminDb();
  const [byAccess, byEmails] = await Promise.all([
    db.collection("members").where("accessEmails", "array-contains", email).limit(1).get(),
    db.collection("members").where("emails", "array-contains", email).limit(1).get(),
  ]);
  const memberDoc = byAccess.docs[0] ?? byEmails.docs[0];
  if (!memberDoc) return { user: null, memberId: null };
  const data = memberDoc.data() ?? {};
  const uid = String((data.auth as { uid?: unknown } | undefined)?.uid ?? memberDoc.id).trim();
  try {
    return { user: await auth.getUser(uid), memberId: memberDoc.id };
  } catch (error) {
    if (errorCode(error) !== "auth/user-not-found") throw error;
    return { user: null, memberId: memberDoc.id };
  }
}

async function wasRecentlySent(email: string) {
  const db = getAdminDb();
  const snap = await db.collection(LOG_COLLECTION).where("email", "==", email).get();
  const cutoff = Date.now() - THROTTLE_MS;
  return snap.docs.some((docSnap) => {
    const data = docSnap.data();
    const createdAt = data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : 0;
    return data.status === "sent" && createdAt > cutoff;
  });
}

async function sendResetEmail(params: { to: string; loginEmail: string; link: string }): Promise<string | null> {
  const apiKey = process.env.BREVO_API_KEY;
  const senderEmail = process.env.BREVO_SENDER_EMAIL;
  const senderName = process.env.BREVO_SENDER_NAME || "La Brouette";

  if (!apiKey) throw new Error("BREVO_API_KEY missing in server env.");
  if (!senderEmail) throw new Error("BREVO_SENDER_EMAIL missing in server env.");

  const loginNote =
    params.loginEmail !== params.to
      ? `\nAttention : ton identifiant de connexion est ${params.loginEmail}.\n`
      : "";
  const textContent = `Bonjour,

Tu as demandé à réinitialiser ton mot de passe sur l'espace adhérent de La Brouette et le Panier.

Clique sur ce lien pour choisir un nouveau mot de passe :
${params.link}
${loginNote}
Ce lien expire au bout d'une heure. Si tu n'es pas à l'origine de cette demande, ignore cet email : ton mot de passe actuel reste valable.`;

  const htmlContent = [
    "<p>Bonjour,</p>",
    "<p>Tu as demandé à réinitialiser ton mot de passe sur l'espace adhérent de La Brouette et le Panier.</p>",
    `<p><a href="${escapeHtml(params.link)}">Choisir un nouveau mot de passe</a></p>`,
    loginNote
      ? `<p><strong>Attention :</strong> ton identifiant de connexion est ${escapeHtml(params.loginEmail)}.</p>`
      : "",
    "<p>Ce lien expire au bout d'une heure. Si tu n'es pas à l'origine de cette demande, ignore cet email : ton mot de passe actuel reste valable.</p>",
  ].join("");

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "api-key": apiKey },
    body: JSON.stringify({
      sender: { email: senderEmail, name: senderName },
      to: [{ email: params.to }],
      subject: "La Brouette - réinitialisation de ton mot de passe",
      htmlContent,
      textContent,
      tags: ["brouette", "password-reset"],
    }),
  });

  if (!response.ok) {
    const raw = await response.text();
    throw new Error(`Brevo send failed (${response.status}): ${raw.slice(0, 700)}`);
  }
  const result = (await response.json().catch(() => ({}))) as { messageId?: string };
  return result.messageId ? String(result.messageId) : null;
}

async function logRequest(entry: {
  email: string;
  status: ResetStatus;
  loginEmail?: string;
  memberId?: string | null;
  authUid?: string | null;
  messageId?: string | null;
  error?: string;
}) {
  try {
    await getAdminDb()
      .collection(LOG_COLLECTION)
      .add({ ...entry, createdAt: FieldValue.serverTimestamp() });
  } catch {
    // Le journal ne doit jamais bloquer la réponse.
  }
}

export async function POST(request: Request) {
  let email = "";
  let account: { memberId: string | null; authUid: string; loginEmail: string } | null = null;
  try {
    const body = (await request.json().catch(() => ({}))) as { email?: string };
    email = normalizeMemberEmail(body.email);
    if (!email || !isEmail(email)) {
      return NextResponse.json({ ok: false, error: "Adresse email invalide." }, { status: 400 });
    }

    if (await wasRecentlySent(email)) {
      await logRequest({ email, status: "throttled" });
      return NextResponse.json({ ok: true });
    }

    const { user, memberId } = await findAccount(email);
    if (!user?.email) {
      await logRequest({ email, status: "no_account", memberId });
      // Même réponse qu'un envoi réussi, pour ne pas révéler quelles adresses ont un compte.
      return NextResponse.json({ ok: true });
    }
    account = { memberId, authUid: user.uid, loginEmail: user.email };

    const link = await getAdminAuth().generatePasswordResetLink(user.email, {
      url: `${resolveOrigin(request)}/auth`,
    });
    const messageId = await sendResetEmail({ to: email, loginEmail: user.email, link });
    await logRequest({ email, status: "sent", ...account, messageId });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erreur inconnue.";
    if (email) await logRequest({ email, status: "error", ...account, error: message.slice(0, 500) });
    return NextResponse.json(
      { ok: false, error: "Impossible d'envoyer l'email pour le moment. Signale le problème de connexion." },
      { status: 500 },
    );
  }
}
