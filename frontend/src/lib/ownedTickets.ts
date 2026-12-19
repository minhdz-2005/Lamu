import type { IssuedTicket, MyTicket } from "./types";

/** Tickets the signed-in user already holds for one event; voided ones are not shown. */
export function ownedTicketsForEvent(
  mine: readonly MyTicket[],
  eventId: string,
): IssuedTicket[] {
  if (!eventId) return [];
  return mine
    .filter((ticket) => ticket.event_id === eventId && ticket.status !== "VOIDED")
    .map((ticket) => ({
      ticket_id: ticket.ticket_id,
      code: ticket.code,
      ticket_type_name: ticket.ticket_type_name,
      status: ticket.status,
    }));
}
