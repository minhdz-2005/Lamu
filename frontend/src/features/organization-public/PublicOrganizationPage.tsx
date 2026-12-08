"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { EventCard } from "@/components/EventCard";
import { Button, EmptyState, ErrorState, SkeletonList } from "@/components/ui";
import { OrganizationCoverImage } from "@/features/organizations/OrganizationCoverImage";
import { request } from "@/lib/apiClient";
import { isIdentityUuid } from "@/lib/authMode";
import { describeError } from "@/lib/errors";
import { validCover } from "@/lib/organizationProfile";
import type { PublicEventListItem, PublicOrganization } from "@/lib/types";

const PAGE = 12;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const obj = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Identity v1.6.0: `id` is what the event filter takes, so a projection without
// it cannot render the page and is treated as an upstream shape change.
const validOrganization = (value: unknown): value is PublicOrganization => {
  const org = value as PublicOrganization;
  return (
    obj(org) &&
    isIdentityUuid(org.id) &&
    typeof org.name === "string" &&
    typeof org.slug === "string" &&
    (org.description === null ||
      (typeof org.description === "string" && org.description.length <= 1000)) &&
    validCover(org.cover)
  );
};

const validEvents = (organizationId: string) => (value: unknown) => {
  const page = value as { items: PublicEventListItem[]; total: number };
  return (
    obj(page) &&
    Number.isSafeInteger(page.total) &&
    page.total >= 0 &&
    Array.isArray(page.items) &&
    page.items.length <= page.total &&
    page.items.every(
      (item) =>
        obj(item) &&
        isIdentityUuid(item.id) &&
        item.organization_id?.toLowerCase() === organizationId.toLowerCase() &&
        typeof item.slug === "string" &&
        typeof item.title === "string" &&
        typeof item.starts_at === "string",
    )
  );
};

export function PublicOrganizationPage({ slug }: { slug: string }) {

  const [organization, setOrganization] = useState<PublicOrganization | null>(null);
  const [events, setEvents] = useState<PublicEventListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const seq = useRef(0);

  const load = useCallback(
    async (append: boolean) => {
      const mine = ++seq.current;
      if (append) setMore(true);
      else setLoading(true);
      setError("");
      try {
        const org = await request<PublicOrganization>(
          `/public/organizations/${encodeURIComponent(slug)}`,
          { validate: validOrganization },
        );
        if (mine !== seq.current) return;
        setOrganization(org);
        const page = await request<{ items: PublicEventListItem[]; total: number }>(
          `/public/events?organization=${org.id}&limit=${PAGE}&offset=${append ? events.length : 0}`,
          { validate: validEvents(org.id) },
        );
        if (mine !== seq.current) return;
        setEvents((current) => (append ? [...current, ...page.items] : page.items));
        setTotal(page.total);
      } catch (err) {
        if (mine !== seq.current) return;
        setError(describeError(err).message);
      } finally {
        if (mine === seq.current) {
          setLoading(false);
          setMore(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slug, events.length],
  );

  useEffect(() => {
    if (slugPattern.test(slug)) void load(false);
    else setError("Đường dẫn tổ chức không hợp lệ.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  if (!slugPattern.test(slug))
    return (
      <EmptyState title="Không tìm thấy tổ chức" description="Đường dẫn không hợp lệ." />
    );

  if (error && !organization)
    return <ErrorState message={error} onRetry={() => void load(false)} />;

  return (
    <div className="stack org-public">
      <div className="card org-public-head">
        <OrganizationCoverImage url={organization?.cover?.url} />
        <div className="stack" style={{ gap: 6 }}>
          <h1 style={{ margin: 0 }}>{organization?.name ?? "…"}</h1>
          {organization?.description && (
            <p className="muted" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
              {organization.description}
            </p>
          )}
          <p className="small muted" style={{ margin: 0 }} aria-live="polite">
            {loading ? "Đang tải…" : `${total} sự kiện đã công bố`}
          </p>
        </div>
      </div>

      {error && organization && (
        <ErrorState message={error} onRetry={() => void load(false)} />
      )}

      {loading && !events.length ? (
        <div className="grid grid-3">
          <SkeletonList count={3} />
        </div>
      ) : events.length ? (
        <>
          <div className="grid grid-3">
            {events.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </div>
          {events.length < total && (
            <div className="row">
              <Button variant="default" disabled={more} onClick={() => void load(true)}>
                {more ? "Đang tải…" : "Xem thêm sự kiện"}
              </Button>
            </div>
          )}
        </>
      ) : (
        !error && (
          <EmptyState
            title="Tổ chức chưa công bố sự kiện nào"
            description="Theo dõi trang này để biết lịch gặp gỡ sắp tới."
          />
        )
      )}
    </div>
  );
}
