"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";

type BrevoEvent = { event: string; date: string | null; link?: string | null; reason?: string | null };

type ResetRequest = {
  id: string;
  createdAt: string | null;
  email: string;
  loginEmail: string | null;
  status: string;
  error: string | null;
  messageId: string | null;
  events: BrevoEvent[];
  eventsError: string | null;
};

type StatusResponse = {
  ok: boolean;
  error?: string;
  auth: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
    disabled: boolean;
    createdAt: string | null;
    lastSignInAt: string | null;
    lastRefreshAt: string | null;
    tokensValidAfter: string | null;
  } | null;
  member: { mustChangePassword: boolean; passwordUpdatedAt: string | null; lastActiveAt: string | null };
  requests: ResetRequest[];
};

const STATUS_LABELS: Record<string, string> = {
  sent: "Email envoyé",
  no_account: "Aucun compte trouvé (rien envoyé)",
  throttled: "Ignorée (demande déjà faite il y a moins de 2 min)",
  error: "Échec de l'envoi",
};

const EVENT_LABELS: Record<string, string> = {
  requests: "Pris en charge par Brevo",
  delivered: "Reçu (délivré)",
  opened: "Ouvert",
  loadedByProxy: "Ouvert (via proxy de la messagerie)",
  clicks: "Lien cliqué",
  deferred: "Envoi différé",
  softBounces: "Rejet temporaire",
  hardBounces: "Rejet définitif (adresse invalide)",
  bounces: "Rejeté",
  blocked: "Bloqué par Brevo",
  invalid: "Adresse invalide",
  spam: "Signalé comme spam",
  error: "Erreur Brevo",
  unsubscribed: "Désinscrit",
};

const NEGATIVE_EVENTS = new Set(["softBounces", "hardBounces", "bounces", "blocked", "invalid", "spam", "error"]);

function formatDateTime(value: string | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

function isAfter(value: string | null | undefined, reference: string | null | undefined) {
  if (!value || !reference) return false;
  return new Date(value).getTime() > new Date(reference).getTime();
}

function firstEvent(events: BrevoEvent[], names: string[]) {
  return events.find((event) => names.includes(event.event)) ?? null;
}

function Step({ label, done, date, negative }: { label: string; done: boolean; date?: string | null; negative?: boolean }) {
  const tone = negative ? "text-ember" : done ? "text-forest" : "text-ink/45";
  return (
    <li className={`flex items-baseline justify-between gap-3 text-sm ${tone}`}>
      <span>
        {negative ? "✕" : done ? "✓" : "○"} {label}
      </span>
      <span className="text-xs text-ink/60">{done || negative ? formatDateTime(date) : "pas encore"}</span>
    </li>
  );
}

export default function PasswordResetPanel({ memberId }: { memberId: string }) {
  const { user } = useAuth();
  const [data, setData] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/members/password-reset-status?memberId=${encodeURIComponent(memberId)}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
      });
      const result = (await response.json().catch(() => ({}))) as StatusResponse;
      if (!response.ok || !result.ok) throw new Error(result.error || "Lecture impossible.");
      setData(result);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Lecture impossible.");
    } finally {
      setLoading(false);
    }
  }, [memberId, user]);

  useEffect(() => {
    setData(null);
    load().catch(() => undefined);
  }, [load]);

  const latest = data?.requests[0] ?? null;
  const latestEvents = latest?.events ?? [];
  const delivered = firstEvent(latestEvents, ["delivered"]);
  const opened = firstEvent(latestEvents, ["opened", "loadedByProxy"]);
  const clicked = firstEvent(latestEvents, ["clicks"]);
  const problem = latestEvents.find((event) => NEGATIVE_EVENTS.has(event.event)) ?? null;
  const passwordChanged =
    latest && isAfter(data?.auth?.tokensValidAfter, latest.createdAt) ? data?.auth?.tokensValidAfter : null;
  const signedInAfter =
    latest && isAfter(data?.auth?.lastSignInAt, latest.createdAt) ? data?.auth?.lastSignInAt : null;

  return (
    <div className="mt-6 rounded-2xl border border-clay/70 bg-stone/50 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-ink/60">Connexion & mot de passe</p>
        <button
          className="rounded-full border border-ink/20 bg-white px-3 py-1 text-xs font-semibold disabled:opacity-50"
          onClick={() => load().catch(() => undefined)}
          disabled={loading}
        >
          {loading ? "Chargement..." : "Actualiser"}
        </button>
      </div>

      {error ? <p className="mt-3 text-sm text-ember">{error}</p> : null}

      {data ? (
        <>
          <div className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <p>
              <span className="text-ink/60">Identifiant de connexion : </span>
              {data.auth?.email ?? "Aucun compte Firebase"}
              {data.auth?.disabled ? <span className="text-ember"> (compte désactivé)</span> : null}
            </p>
            <p>
              <span className="text-ink/60">Compte créé : </span>
              {formatDateTime(data.auth?.createdAt)}
            </p>
            <p>
              <span className="text-ink/60">Dernière connexion : </span>
              {formatDateTime(data.auth?.lastSignInAt)}
            </p>
            <p>
              <span className="text-ink/60">Dernière activité : </span>
              {formatDateTime(data.member.lastActiveAt)}
            </p>
            <p>
              <span className="text-ink/60">Dernier changement de mot de passe : </span>
              {formatDateTime(data.auth?.tokensValidAfter)}
            </p>
            <p>
              <span className="text-ink/60">Mot de passe provisoire à changer : </span>
              {data.member.mustChangePassword ? "Oui" : "Non"}
            </p>
          </div>

          <p className="mt-4 text-xs font-semibold uppercase tracking-[0.2em] text-ink/60">
            Dernière demande de réinitialisation
          </p>
          {latest ? (
            <div className="mt-2 rounded-xl border border-clay/60 bg-white p-3">
              <p className="text-sm">
                <span className="font-semibold">{formatDateTime(latest.createdAt)}</span> — demandée pour{" "}
                {latest.email}
                {latest.loginEmail && latest.loginEmail !== latest.email ? ` (compte ${latest.loginEmail})` : ""}
              </p>
              <p className={`text-sm ${latest.status === "sent" ? "text-ink/80" : "text-ember"}`}>
                {STATUS_LABELS[latest.status] ?? latest.status}
                {latest.error ? ` : ${latest.error}` : ""}
              </p>
              {latest.status === "sent" ? (
                <ul className="mt-2 flex flex-col gap-1">
                  <Step label="Envoyé" done date={latest.createdAt} />
                  {problem ? (
                    <Step
                      label={`${EVENT_LABELS[problem.event] ?? problem.event}${problem.reason ? ` : ${problem.reason}` : ""}`}
                      done={false}
                      negative
                      date={problem.date}
                    />
                  ) : null}
                  <Step label="Reçu dans la boîte mail" done={Boolean(delivered)} date={delivered?.date} />
                  <Step label="Email ouvert" done={Boolean(opened)} date={opened?.date} />
                  <Step label="Lien cliqué" done={Boolean(clicked)} date={clicked?.date} />
                  <Step label="Nouveau mot de passe enregistré" done={Boolean(passwordChanged)} date={passwordChanged} />
                  <Step label="Connecté depuis" done={Boolean(signedInAfter)} date={signedInAfter} />
                </ul>
              ) : null}
              {latest.status === "sent" && !latest.messageId ? (
                <p className="mt-2 text-xs text-ink/55">
                  Suivi Brevo indisponible pour cette demande (envoyée avant la mise en place du suivi).
                </p>
              ) : null}
              {latest.eventsError ? (
                <p className="mt-2 text-xs text-ember">Suivi Brevo indisponible : {latest.eventsError}</p>
              ) : null}
              <p className="mt-2 text-xs text-ink/55">
                « Ouvert » n&apos;est qu&apos;indicatif : certaines messageries (Apple Mail, Gmail) ouvrent les mails
                automatiquement ou bloquent ce suivi.
              </p>
            </div>
          ) : (
            <p className="mt-2 text-sm text-ink/65">Aucune demande de réinitialisation.</p>
          )}

          {data.requests.length > 1 ? (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-semibold text-ink/70">
                Demandes précédentes ({data.requests.length - 1})
              </summary>
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {data.requests.slice(1).map((entry) => {
                  const entryClicked = firstEvent(entry.events, ["clicks"]);
                  const entryDelivered = firstEvent(entry.events, ["delivered"]);
                  return (
                    <li key={entry.id} className="flex flex-wrap justify-between gap-2 border-b border-clay/40 py-1">
                      <span>
                        {formatDateTime(entry.createdAt)} — {entry.email}
                      </span>
                      <span className="text-ink/70">
                        {STATUS_LABELS[entry.status] ?? entry.status}
                        {entryDelivered ? " · reçu" : ""}
                        {entryClicked ? " · cliqué" : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </details>
          ) : null}
        </>
      ) : loading ? (
        <p className="mt-3 text-sm text-ink/65">Chargement...</p>
      ) : null}
    </div>
  );
}
