export const SUPPORTED_EVENT_TEMPLATES = {
    RegistrationConfirmed: "registration_confirmed",
    TicketIssued: "ticket_issued",
    ReservationReleased: "reservation_released",
    BookingCancelled: "booking_cancelled",
} as const;

export type SupportedEventType = keyof typeof SUPPORTED_EVENT_TEMPLATES;
export type TemplateKey = (typeof SUPPORTED_EVENT_TEMPLATES)[SupportedEventType];

export interface EventEnvelope {
    event_id: string;
    event_type: SupportedEventType;
    version: number;
    occurred_at: string;
    aggregate_type: string;
    aggregate_id: string;
    producer: string;
    payload: Record<string, unknown>;
}

export interface ParsedNotificationEvent {
    messageId: string;
    eventType: SupportedEventType;
    templateKey: TemplateKey;
    recipientEmail: string;
    recipientUserId: string | null;
    payload: Record<string, unknown>;
    envelope: EventEnvelope;
}

const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseNotificationEvent(
    rawBody: string,
    amqpMessageId?: string,
): ParsedNotificationEvent {
    let data: unknown;
    try {
        data = JSON.parse(rawBody);
    } catch {
        throw new Error("Invalid JSON message body");
    }

    if (!data || typeof data !== "object") {
        throw new Error("Envelope must be a JSON object");
    }

    const env = data as Record<string, unknown>;
    const eventId = typeof env.event_id === "string" ? env.event_id.trim() : "";
    if (!UUID_REGEX.test(eventId)) {
        throw new Error(`Invalid or missing event_id UUID: "${eventId}"`);
    }

    // messaging.md §5: message_id phải trùng khớp tuyệt đối với event_id
    if (amqpMessageId && amqpMessageId.trim() !== eventId) {
        throw new Error(
            `AMQP message_id (${amqpMessageId}) does not match envelope event_id (${eventId})`,
        );
    }

    const eventType = env.event_type as SupportedEventType;
    if (!(eventType in SUPPORTED_EVENT_TEMPLATES)) {
        throw new Error(`Unsupported event_type: "${String(env.event_type)}"`);
    }

    if (!env.payload || typeof env.payload !== "object" || Array.isArray(env.payload)) {
        throw new Error("Missing or invalid payload object");
    }

    const payload = env.payload as Record<string, unknown>;

    // BR-NTF-01: recipient_email bắt buộc nằm trong payload, không đoán, không gọi ngược Identity
    const recipientEmail =
        typeof payload.recipient_email === "string"
            ? payload.recipient_email.trim().toLowerCase()
            : "";
    if (!recipientEmail || !recipientEmail.includes("@")) {
        throw new Error("Missing or invalid payload.recipient_email");
    }

    const rawUserId = payload.recipient_user_id;
    const recipientUserId =
        typeof rawUserId === "string" && UUID_REGEX.test(rawUserId)
            ? rawUserId
            : null;

    return {
        messageId: eventId,
        eventType,
        templateKey: SUPPORTED_EVENT_TEMPLATES[eventType],
        recipientEmail,
        recipientUserId,
        payload,
        envelope: env as unknown as EventEnvelope,
    };
}