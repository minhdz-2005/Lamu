"use client";

import { useEffect, useState } from "react";
import { Button, Field, focusField } from "@/components/ui";
import { request } from "@/lib/apiClient";
import type { OrganizerEvent, Paged } from "@/lib/types";
import { DetailDialog } from "./DetailDialog";
import { DetailOperationStatus, type DetailOperationFeedback } from "./DetailOperationStatus";
import { RoleSelection, type OrgRoleCode } from "./RoleSelection";
import { detailCopy as copy, type DetailDialogPhase } from "./detailData";

interface InviteMemberDialogProps extends DetailOperationFeedback {
  readonly phase?: DetailDialogPhase;
  readonly orgId?: string;
  readonly events?: readonly OrganizerEvent[];
  readonly onClose: () => void;
  readonly onSubmit?: (email: string, roles: readonly OrgRoleCode[], speakerEventId: string | null) => void;
}

type EventsState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly items: readonly OrganizerEvent[] }
  | { readonly status: "error" };

const emailField = "org-detail-invite-email";
const eventField = "org-detail-invite-event";
const choiceStyle = (disabled: boolean) => ({
  display: "flex",
  alignItems: "flex-start",
  gap: 12,
  padding: 14,
  borderRadius: 12,
  background: "var(--bg-tint)",
  margin: 0,
  cursor: disabled ? "not-allowed" : "pointer",
  opacity: disabled ? .65 : 1,
} as const);
const checkboxStyle = { margin: "3px 0 0", width: 16, height: 16, minHeight: 16, flexShrink: 0, padding: 0, accentColor: "var(--primary)" } as const;

export function InviteMemberDialog({ phase = "normal", orgId, events, busy, unknown = phase === "unknown", error, onClose, onSubmit, onRetry }: InviteMemberDialogProps) {
  const [email, setEmail] = useState(phase === "recipient_error" ? "mai.tran@example.test" : "");
  const [roles, setRoles] = useState<readonly OrgRoleCode[]>([]);
  const [speaker, setSpeaker] = useState(false);
  const [eventId, setEventId] = useState("");
  const [eventsState, setEventsState] = useState<EventsState>(() =>
    events ? { status: "ready", items: events } : orgId ? { status: "loading" } : { status: "ready", items: [] },
  );
  const [eventsAttempt, setEventsAttempt] = useState(0);
  const [invalidEmail, setInvalidEmail] = useState(phase === "inline_error");
  const [invalidEvent, setInvalidEvent] = useState(false);
  const pending = busy || phase === "submitting";
  const locked = pending || unknown;

  useEffect(() => {
    if (events) {
      setEventsState({ status: "ready", items: events });
      return;
    }
    if (!orgId) return;
    let active = true;
    setEventsState({ status: "loading" });
    request<Paged<OrganizerEvent>>(`/organizations/${encodeURIComponent(orgId)}/events?limit=100`)
      .then((data) => {
        if (active) setEventsState({ status: "ready", items: data.items });
      })
      .catch(() => {
        if (active) setEventsState({ status: "error" });
      });
    return () => { active = false; };
  }, [events, orgId, eventsAttempt]);

  const availableEvents = eventsState.status === "ready" ? eventsState.items : [];
  const speakerDisabled = locked || availableEvents.length === 0;

  function toggleSpeaker(checked: boolean) {
    setSpeaker(checked);
    setInvalidEvent(false);
    if (!checked) setEventId("");
  }

  function submit() {
    const normalized = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) {
      setInvalidEmail(true);
      focusField(emailField);
      return;
    }
    if (speaker && !eventId) {
      setInvalidEvent(true);
      focusField(eventField);
      return;
    }
    onSubmit?.(normalized, roles, speaker ? eventId : null);
  }

  return <DetailDialog title={copy.invite} description={copy.inviteDescription} submitLabel={copy.createInvitation} pending={pending} disableSubmit={unknown} onClose={onClose} onSubmit={onSubmit && submit}>
    <DetailOperationStatus error={error ?? (phase === "recipient_error" ? copy.recipientError : undefined)} unknown={unknown} onRetry={onRetry} />
    <Field name={emailField} label={copy.email} type="email" required requiredMark maxLength={254} autoComplete="off" placeholder={copy.emailPlaceholder} value={email} onChange={(value) => { setEmail(value); setInvalidEmail(false); }} disabled={pending} readOnly={unknown} error={invalidEmail ? copy.emailError : undefined} />
    <RoleSelection value={roles} onChange={setRoles} disabled={locked} invite />
    <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }} disabled={locked}>
      <legend style={{ fontSize: 14, marginBottom: 8, fontWeight: 500 }}>{copy.eventRoleChoice}</legend>
      <label className="org-detail-role-choice" style={choiceStyle(speakerDisabled)}>
        <input type="checkbox" name="org-detail-role-SPEAKER" checked={speaker} onChange={(event) => toggleSpeaker(event.target.checked)} disabled={speakerDisabled} style={checkboxStyle} />
        <span style={{ minWidth: 0 }}>
          <strong style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{copy.speakerChoice}</strong>
          <span className="small" style={{ display: "block", fontSize: 11, fontWeight: 400, color: "var(--text-soft)", lineHeight: 1.5 }}>{copy.speakerHint}</span>
        </span>
      </label>
      <div aria-live="polite">
        {eventsState.status === "loading" && <p className="muted small" style={{ margin: "8px 0 0" }}>{copy.eventsLoading}</p>}
        {eventsState.status === "error" && <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
          <p className="field-error" style={{ margin: 0 }}>{copy.eventsError}</p>
          <Button size="sm" onClick={() => setEventsAttempt((attempt) => attempt + 1)} disabled={locked}>{copy.eventsRetry}</Button>
        </div>}
        {eventsState.status === "ready" && availableEvents.length === 0 && <p className="muted small" style={{ margin: "8px 0 0" }}>{copy.eventsEmpty}</p>}
        {speaker && availableEvents.length > 0 && <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor={eventField}>{copy.eventLabel}<span aria-hidden="true"> *</span></label>
          <select id={eventField} name={eventField} value={eventId} onChange={(event) => { setEventId(event.target.value); setInvalidEvent(false); }} disabled={locked} aria-invalid={invalidEvent || undefined} aria-describedby={invalidEvent ? `${eventField}-error` : undefined} className={invalidEvent ? "input-invalid" : undefined}>
            <option value="">{copy.eventPlaceholder}</option>
            {availableEvents.map((event) => <option key={event.id} value={event.id}>{event.title}</option>)}
          </select>
          {invalidEvent && <p className="field-error" id={`${eventField}-error`}>{copy.eventError}</p>}
        </div>}
      </div>
    </fieldset>
    <p style={{ margin: 0, background: "var(--surface-2)", padding: 12, borderRadius: 12, fontSize: 12, color: "var(--text-soft)", lineHeight: 1.6 }}>{copy.inAppNote}</p>
  </DetailDialog>;
}
