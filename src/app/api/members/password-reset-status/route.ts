import { NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import type { UserRecord } from "firebase-admin/auth";
import { getAdminAuth, getAdminDb } from "@/lib/firebase/admin";
import { normalizeMemberEmail, normalizeMemberRole } from "@/lib/memberAuthSync";

export const runtime = "nodejs";

const LOG_COLLECTION = "authPasswordResetRequests";
const MAX_REQUESTS = 10;
const MAX_TRACKED_EMAILS = 3;

type BrevoEvent = {
  event: string;
  date: string | null;
  link?: string | null;
  reason?: string | null;
};

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: string }).code ?? "")
    : "";
}

function toIso(value: unknown) {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function requireAdmin(request: Request) {
  const match = (request.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const db = getAdminDb();
  const decoded = await getAdminAuth().verifyIdToken(match[1]);
  const accessSnap = await db.collection("memberAccess").doc(decoded.uid).get();
  const accessData = accessSnap.exists ? accessSnap.data() ?? {} : {};
  const memberId = String(accessData.memberId ?? decoded.uid).trim();
  const memberSnap = memberId ? await db.collection("members").doc(memberId).get() : null;
  const memberData = memberSnap?.exists ? memberSnap.data() ?? {} : {};
  const role = normalizeMemberRole((memberData.auth as { role?: unknown } | undefined)?.role ?? accessData.role);
  return role === "admin";
}

function memberEmails(data: Record<string, unknown>) {
  const values = [
    data.email,
    data.secondaryEmail,
    ...(Array.isArray(data.emails) ? data.emails : []),
    ...(Array.isArray(data.accessEmails) ? data.accessEmails : []),
  ];
  return Array.from(new Set(values.map(normalizeMemberEmail).filter(Boolean))).slice(0, 30);
}

async function findAuthUser(memberId: string, data: Record<string, unknown>, emails: string[]) {
  const auth = getAdminAuth();
  const uid = String((data.auth as { uid?: unknown } | undefined)?.uid ?? memberId).trim();
  try {
    return await auth.getUser(uid);
  } catch (error) {
    if (errorCode(error) !== "auth/user-not-found") throw error;
  }
  for (const email of emails) {
    try {
      return await auth.getUserByEmail(email);
    } catch (error) {
      if (errorCode(error) !== "auth/user-not-found") throw error;
    }
  }
  return null;
}

async function fetchBrevoEvents(messageId: string): Promise<{ events: BrevoEvent[]; error: string | null }> {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return { events: [], error: "BREVO_API_KEY manquante." };

  const params = new URLSearchParams({ messageId, limit: "100", sort: "asc", days: "90" });
  try {
    const response = await fetch(`https://api.brevo.com/v3/smtp/statistics/events?${params}`, {
      headers: { "api-key": apiKey, accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      const raw = await response.text();
      return { events: [], error: `Brevo ${response.status}: ${raw.slice(0, 200)}` };
    }
    const data = (await response.json().catch(() => ({}))) as {
      events?: { event?: string; date?: string; link?: string; reason?: string }[];
    };
    return {
      events: (data.events ?? []).map((event) => ({
        event: String(event.event ?? ""),
        date: toIso(event.date),
        link: event.link ?? null,
        reason: event.reason ?? null,
      })),
      error: null,
    };
  } catch (error) {
    return { events: [], error: error instanceof Error ? error.message : "Brevo injoignable." };
  }
}

function authSummary(user: UserRecord | null) {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email ?? null,
    emailVerified: user.emailVerified,
    disabled: user.disabled,
    createdAt: toIso(user.metadata.creationTime),
    lastSignInAt: toIso(user.metadata.lastSignInTime),
    lastRefreshAt: toIso(user.metadata.lastRefreshTime),
    // Mis à jour par Firebase à chaque changement de mot de passe (ou déconnexion forcée).
    tokensValidAfter: toIso(user.tokensValidAfterTime),
  };
}

export async function GET(request: Request) {
  try {
    if (!(await requireAdmin(request))) {
      return NextResponse.json({ ok: false, error: "Action réservée aux admins." }, { status: 403 });
    }

    const memberId = new URL(request.url).searchParams.get("memberId")?.trim() ?? "";
    if (!memberId) {
      return NextResponse.json({ ok: false, error: "memberId manquant." }, { status: 400 });
    }

    const db = getAdminDb();
    const memberSnap = await db.collection("members").doc(memberId).get();
    if (!memberSnap.exists) {
      return NextResponse.json({ ok: false, error: "Adhérent introuvable." }, { status: 404 });
    }
    const data = memberSnap.data() ?? {};
    const emails = memberEmails(data);

    const [byMember, byEmail, user] = await Promise.all([
      db.collection(LOG_COLLECTION).where("memberId", "==", memberId).get(),
      emails.length ? db.collection(LOG_COLLECTION).where("email", "in", emails).get() : null,
      findAuthUser(memberId, data, emails),
    ]);

    const docs = new Map<string, Record<string, unknown>>();
    [...byMember.docs, ...(byEmail?.docs ?? [])].forEach((docSnap) => docs.set(docSnap.id, docSnap.data()));

    const requests = Array.from(docs.entries())
      .map(([id, entry]) => ({
        id,
        createdAt: toIso(entry.createdAt),
        email: String(entry.email ?? ""),
        loginEmail: entry.loginEmail ? String(entry.loginEmail) : null,
        status: String(entry.status ?? ""),
        error: entry.error ? String(entry.error) : null,
        messageId: entry.messageId ? String(entry.messageId) : null,
      }))
      .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
      .slice(0, MAX_REQUESTS);

    let tracked = 0;
    const withEvents = await Promise.all(
      requests.map(async (entry) => {
        if (entry.status !== "sent" || !entry.messageId || tracked >= MAX_TRACKED_EMAILS) {
          return { ...entry, events: [] as BrevoEvent[], eventsError: null as string | null };
        }
        tracked += 1;
        const { events, error } = await fetchBrevoEvents(entry.messageId);
        return { ...entry, events, eventsError: error };
      }),
    );

    const memberAuth = (data.auth ?? {}) as Record<string, unknown>;
    return NextResponse.json({
      ok: true,
      auth: authSummary(user),
      member: {
        mustChangePassword: Boolean(memberAuth.mustChangePassword),
        passwordUpdatedAt: toIso(memberAuth.passwordUpdatedAt),
        lastActiveAt: toIso(data.lastActiveAt),
      },
      requests: withEvents,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erreur inconnue.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
