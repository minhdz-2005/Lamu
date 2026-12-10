"use client";

import { useEffect, useState } from "react";

import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { Badge, Banner, Button, EventStatusBadge, Field, Select, SkeletonList, cx, focusField } from "@/components/ui";
import { request } from "@/lib/apiClient";
import { copyText } from "@/lib/clipboard";
import { ApiException, describeError } from "@/lib/errors";
import { formatDateTime, isValidSlug, slugify, toInputValue, toRfc3339 } from "@/lib/format";
import { useRetryAfter } from "./useRetryAfter";
import type { AvailabilityItem, ManageableEventDetail, OrganizerEvent, Paged } from "@/lib/types";
import type { Right } from "./rights";

// 00 §6 / BR-FMT-08: fixed at MUST, no field to choose it.
const TIMEZONE = "Asia/Ho_Chi_Minh";

interface Props {
  orgId: string;
  events: OrganizerEvent[];
  loading: boolean;
  error: { message: string } | null;
  onRetry: () => void;
  rights: Set<Right>;
  status: string;
  onStatusChange: (status: string) => void;
  onCreated: (eventId: string) => void;
  onOpenSell: (eventId: string) => void;
  onChanged: () => void;
}

interface DraftForm {
  title: string;
  slug: string;
  description: string;
  starts_at: string;
  ends_at: string;
  venue_name: string;
  venue_address: string;
}

function defaultDraft(): DraftForm {
  const start = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 2 * 3600 * 1000);
  return {
    title: "",
    slug: "",
    description: "",
    starts_at: toInputValue(start.toISOString()),
    ends_at: toInputValue(end.toISOString()),
    venue_name: "",
    venue_address: "",
  };
}

/** Event khoá slug và giờ sau PUBLISHED (catalog §4), nên form phải báo trước. */
interface Locks {
  slug: boolean;
  time: boolean;
}

function validateDraft(form: DraftForm, locks: Locks): Partial<Record<keyof DraftForm, string>> {
  const found: Partial<Record<keyof DraftForm, string>> = {};
  if (!form.title.trim()) found.title = "Trường này không được để trống.";
  else if (form.title.length > 120) found.title = "Tiêu đề tối đa 120 ký tự.";
  if (!locks.slug) {
    if (!form.slug) found.slug = "Trường này không được để trống.";
    else if (!isValidSlug(form.slug)) found.slug = "Slug chỉ dùng a-z, 0-9, dấu `-`, dài 3–60 ký tự.";
  }
  if (!form.description.trim()) found.description = "Trường này không được để trống.";
  else if (form.description.length > 2000) found.description = "Mô tả tối đa 2000 ký tự.";
  if (!locks.time) {
    if (!form.starts_at) found.starts_at = "Trường này không được để trống.";
    else if (new Date(form.starts_at).getTime() > Date.now() + 730 * 24 * 3600 * 1000)
      found.starts_at = "Không đặt event quá 2 năm sau.";
    if (!form.ends_at) found.ends_at = "Trường này không được để trống.";
    else if (form.starts_at && new Date(form.ends_at).getTime() <= new Date(form.starts_at).getTime())
      found.ends_at = "ends_at phải sau starts_at.";
  }
  return found;
}

function draftBody(form: DraftForm, locks: Locks) {
  const body: Record<string, string | object> = {
    title: form.title.trim(),
    description: form.description.trim(),
    venue:
      form.venue_name.trim() || form.venue_address.trim()
        ? { name: form.venue_name.trim(), address: form.venue_address.trim() }
        : {},
  };
  if (!locks.slug) body.slug = form.slug;
  if (!locks.time) {
    const starts_at = toRfc3339(form.starts_at);
    const ends_at = toRfc3339(form.ends_at);
    if (starts_at) body.starts_at = starts_at;
    if (ends_at) body.ends_at = ends_at;
  }
  return body;
}

export function EventsTab({
  orgId,
  events,
  loading,
  error,
  onRetry,
  rights,
  status,
  onStatusChange,
  onCreated,
  onOpenSell,
  onChanged,
}: Props) {
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<OrganizerEvent | null>(null);
  const [publishing, setPublishing] = useState<OrganizerEvent | null>(null);
  const [canceling, setCanceling] = useState<OrganizerEvent | null>(null);

  const rows = [...events]
    .filter((event) => !status || event.status === status)
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());

  return (
    <div className="stack">
      <div className="spread">
        <Select
          label="Trạng thái"
          name="status"
          value={status}
          onChange={(event) => onStatusChange(event.target.value)}
        >
          <option value="">Tất cả</option>
          <option value="DRAFT">DRAFT</option>
          <option value="PUBLISHED">PUBLISHED</option>
          <option value="CANCELLED">CANCELLED</option>
        </Select>
        <div style={{ marginLeft: "auto" }}>
          <Button
            variant="primary"
            disabled={!rights.has("event.create")}
            title={rights.has("event.create") ? undefined : "Bạn cần quyền tạo event."}
            onClick={() => setCreating(true)}
          >
            + Tạo event
          </Button>
        </div>
      </div>

      {error && <ErrorBanner message={error.message} onRetry={onRetry} />}

      {loading ? (
        <div className="stack">
          <SkeletonList count={4} height={44} />
        </div>
      ) : rows.length === 0 ? (
        <div className="card">
          <div className="stack" style={{ textAlign: "center" }}>
            <p className="muted" style={{ margin: 0 }}>
              {events.length === 0 ? "Chưa có event." : "Không có event nào khớp bộ lọc trạng thái."}
            </p>
            {events.length === 0 && rights.has("event.create") && (
              <div>
                <Button variant="primary" onClick={() => setCreating(true)}>
                  Tạo event đầu tiên
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="card table-wrap" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Slug</th>
                <th scope="col">Status</th>
                <th scope="col">Bắt đầu</th>
                <th scope="col">Hành động</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((event) => (
                <tr key={event.id}>
                  <td>
                    {event.status === "PUBLISHED" ? (
                      <a href={`/events/${event.slug}`}>{event.title}</a>
                    ) : (
                      <span>{event.title}</span>
                    )}
                  </td>
                  <td className="mono small muted">{event.slug}</td>
                  <td>
                    <EventStatusBadge status={event.status} />
                  </td>
                  <td className="nowrap">{formatDateTime(event.starts_at)}</td>
                  <td>
                    <div className="row nowrap" style={{ gap: 6 }}>
                      {event.status !== "CANCELLED" && rights.has("event.update") && (
                        <Button size="sm" onClick={() => setEditing(event)}>
                          Sửa
                        </Button>
                      )}
                      {event.status === "DRAFT" && rights.has("event.publish") && (
                        <Button size="sm" onClick={() => setPublishing(event)}>
                          Publish
                        </Button>
                      )}
                      {event.status === "PUBLISHED" && rights.has("event.update") && (
                        <Button size="sm" onClick={() => onOpenSell(event.id)}>
                          Bán vé
                        </Button>
                      )}
                      {event.status !== "CANCELLED" && rights.has("event.cancel") && (
                        <Button size="sm" variant="danger" onClick={() => setCanceling(event)}>
                          Hủy
                        </Button>
                      )}
                      {event.status === "CANCELLED" && <span className="muted">—</span>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <CreateEventModal
          orgId={orgId}
          onClose={() => setCreating(false)}
          onCreated={(eventId) => {
            setCreating(false);
            onChanged();
            onCreated(eventId);
          }}
        />
      )}
      {editing && (
        <EditEventModal
          event={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
          toast={toast}
        />
      )}
      {publishing && (
        <PublishDialog
          event={publishing}
          onClose={() => setPublishing(null)}
          onRefresh={onChanged}
          onDone={() => {
            setPublishing(null);
            onChanged();
          }}
          toast={toast}
        />
      )}
      {canceling && (
        <CancelDialog
          event={canceling}
          onClose={() => setCanceling(null)}
          onDone={() => {
            setCanceling(null);
            onChanged();
          }}
          toast={toast}
        />
      )}
    </div>
  );
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Banner kind="error">
      {message}{" "}
      <Button size="sm" onClick={onRetry}>
        Thử lại
      </Button>
    </Banner>
  );
}

function CreateEventModal({
  orgId,
  onClose,
  onCreated,
}: {
  orgId: string;
  onClose: () => void;
  onCreated: (eventId: string) => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<DraftForm>(defaultDraft);
  const [slugEdited, setSlugEdited] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof DraftForm, string>>>({});
  const [failure, setFailure] = useState<{ message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const retry = useRetryAfter();

  const set = (key: keyof DraftForm) => (value: string) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "title" && !slugEdited) next.slug = slugify(value);
      return next;
    });
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const validate = () => validateDraft(form, { slug: false, time: false });

  const submit = async () => {
    const found = validate();
    if (Object.keys(found).length > 0) {
      setErrors(found);
      focusField(Object.keys(found)[0]);
      return;
    }
    if (retry.waiting) return;
    setBusy(true);
    setFailure(null);
    try {
      const body = {
        organization_id: orgId,
        timezone: TIMEZONE,
        ...draftBody(form, { slug: false, time: false }),
      };
      const created = await request<{ event_id: string; version: number }>("/events", {
        method: "POST",
        body,
      });
      toast.push("Đã tạo bản nháp.", "success");
      onCreated(created.event_id);
    } catch (err) {
      retry.hold(err);
      setFailure(describeError(err));
      if (err instanceof ApiException && err.code === "SLUG_TAKEN") focusField("slug");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Tạo event"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Hủy</Button>
          <Button variant="primary" loading={busy} disabled={retry.waiting} onClick={() => void submit()}>
            {busy ? "Đang lưu..." : retry.waiting ? `Chờ ${retry.seconds} giây` : "Tạo bản nháp"}
          </Button>
        </>
      }
    >
      {failure && <ErrorBanner message={failure.message} onRetry={() => void submit()} />}
      <Field
        name="title"
        label="Tiêu đề"
        requiredMark
        maxLength={120}
        value={form.title}
        onChange={set("title")}
        error={errors.title}
      />
      <Field
        name="slug"
        label="Slug"
        requiredMark
        mono
        value={form.slug}
        onChange={(value) => {
          setSlugEdited(true);
          set("slug")(value.toLowerCase());
        }}
        error={errors.slug}
        hint="Đường dẫn công khai: /events/<slug>"
      />
      <div className="field">
        <label htmlFor="description">Mô tả *</label>
        <textarea
          id="description"
          value={form.description}
          maxLength={2000}
          onChange={(event) => set("description")(event.target.value)}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? "description-error" : undefined}
          className={cx(errors.description && "input-invalid")}
        />
        <div className="spread">
          {errors.description ? (
            <p className="field-error" id="description-error">
              {errors.description}
            </p>
          ) : (
            <span />
          )}
          <span className="muted small">{form.description.length}/2000</span>
        </div>
      </div>
      <div className="row">
        <Field
          name="starts_at"
          label="Bắt đầu"
          type="datetime-local"
          requiredMark
          value={form.starts_at}
          onChange={set("starts_at")}
          error={errors.starts_at}
        />
        <Field
          name="ends_at"
          label="Kết thúc"
          type="datetime-local"
          requiredMark
          value={form.ends_at}
          onChange={set("ends_at")}
          error={errors.ends_at}
        />
      </div>
      <p className="muted small" style={{ margin: 0 }}>Giờ theo Asia/Ho_Chi_Minh (UTC+07:00).</p>
      <div className="row">
        <Field name="venue_name" label="Địa điểm (tên)" value={form.venue_name} onChange={set("venue_name")} />
        <Field name="venue_address" label="Địa chỉ" value={form.venue_address} onChange={set("venue_address")} />
      </div>
    </Modal>
  );
}

/** PATCH /events/{id} với If-Match: chỉ gửi field thay đổi (catalog §4). */
function EditEventModal({
  event,
  onClose,
  onSaved,
  toast,
}: {
  event: OrganizerEvent;
  onClose: () => void;
  onSaved: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [detail, setDetail] = useState<ManageableEventDetail | null>(null);
  const [form, setForm] = useState<DraftForm | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof DraftForm, string>>>({});
  const [failure, setFailure] = useState<{ message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useRetryAfter();
  const published = detail?.status === "PUBLISHED";
  const locks: Locks = { slug: published, time: published };

  useEffect(() => {
    let alive = true;
    setFailure(null);
    request<ManageableEventDetail>(`/events/${event.id}`)
      .then((data) => {
        if (!alive) return;
        setDetail(data);
        setForm({
          title: data.title,
          slug: data.slug,
          description: data.description,
          starts_at: toInputValue(data.starts_at),
          ends_at: toInputValue(data.ends_at),
          venue_name: data.venue?.name ?? "",
          venue_address: data.venue?.address ?? "",
        });
      })
      .catch((err) => {
        if (alive) setFailure(describeError(err));
      });
    return () => {
      alive = false;
    };
  }, [event.id, attempt]);

  const set = (key: keyof DraftForm) => (value: string) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const changed = () => {
    if (!detail || !form) return {};
    const next = draftBody(form, locks) as Record<string, unknown>;
    const previous: Record<string, unknown> = {
      title: detail.title,
      slug: detail.slug,
      description: detail.description,
      starts_at: toRfc3339(toInputValue(detail.starts_at)),
      ends_at: toRfc3339(toInputValue(detail.ends_at)),
      venue: { name: detail.venue?.name ?? "", address: detail.venue?.address ?? "" },
    };
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(next)) {
      const before = previous[field];
      if (JSON.stringify(value) !== JSON.stringify(before)) out[field] = value;
    }
    return out;
  };

  const submit = async () => {
    if (!form || !detail) return;
    const found = validateDraft(form, locks);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      focusField(Object.keys(found)[0]);
      return;
    }
    const body = changed();
    if (Object.keys(body).length === 0) {
      toast.push("Không có thay đổi để lưu.", "info");
      return;
    }
    if (retry.waiting) return;
    setBusy(true);
    setFailure(null);
    try {
      await request(`/events/${detail.id}`, {
        method: "PATCH",
        body,
        headers: { "If-Match": String(detail.version) },
      });
      toast.push("Đã lưu thay đổi.", "success");
      onSaved();
    } catch (err) {
      retry.hold(err);
      setFailure(describeError(err));
      // 409 version lệch: trang khác đã sửa — đóng để tải lại danh sách, nên
      // lý do phải đi qua Toast thì người dùng còn nhìn thấy.
      if (err instanceof ApiException && err.code === "CONFLICT") {
        toast.push(describeError(err).message, "error");
        onSaved();
      }
      if (err instanceof ApiException && err.code === "SLUG_TAKEN")
        setErrors((prev) => ({ ...prev, slug: "Đường dẫn (slug) này đã tồn tại." }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Sửa ${event.title}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Đóng</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!form || retry.waiting}
            onClick={() => void submit()}
          >
            {busy ? "Đang lưu..." : retry.waiting ? `Chờ ${retry.seconds} giây` : "Lưu thay đổi"}
          </Button>
        </>
      }
    >
      {!detail && !failure && <p className="muted">Đang tải dữ liệu event…</p>}
      {failure && (
        <ErrorBanner
          message={failure.message}
          // Lỗi tải detail khác lỗi ghi: khi form chưa có dữ liệu thì submit()
          // return sớm, nên "Thử lại" phải nạp lại detail chứ không gửi PATCH.
          onRetry={() => (detail ? void submit() : void setAttempt((n) => n + 1))}
        />
      )}
      {detail && form && (
        <div className="stack">
          {published && (
            <Banner kind="warn">
              Event đã publish nên slug và giờ tổ chức bị khoá; chỉ sửa được tiêu đề, mô tả, địa điểm.
            </Banner>
          )}
          <Field
            name="title"
            label="Tiêu đề"
            requiredMark
            maxLength={120}
            value={form.title}
            onChange={set("title")}
            error={errors.title}
          />
          <Field
            name="slug"
            label="Slug"
            mono
            readOnly={locks.slug}
            value={form.slug}
            onChange={(value) => set("slug")(value.toLowerCase())}
            error={errors.slug}
            hint={locks.slug ? "Không đổi được sau publish." : "Đường dẫn công khai: /events/<slug>"}
          />
          <div className="field">
            <label htmlFor="edit-description">Mô tả *</label>
            <textarea
              id="edit-description"
              value={form.description}
              maxLength={2000}
              onChange={(event) => set("description")(event.target.value)}
              aria-invalid={errors.description ? true : undefined}
              aria-describedby={errors.description ? "edit-description-error" : undefined}
              className={cx(errors.description && "input-invalid")}
            />
            <div className="spread">
              {errors.description ? (
                <p className="field-error" id="edit-description-error">
                  {errors.description}
                </p>
              ) : (
                <span />
              )}
              <span className="muted small">{form.description.length}/2000</span>
            </div>
          </div>
          <div className="row">
            <Field
              name="starts_at"
              label="Bắt đầu"
              type="datetime-local"
              readOnly={locks.time}
              value={form.starts_at}
              onChange={set("starts_at")}
              error={errors.starts_at}
            />
            <Field
              name="ends_at"
              label="Kết thúc"
              type="datetime-local"
              readOnly={locks.time}
              value={form.ends_at}
              onChange={set("ends_at")}
              error={errors.ends_at}
            />
          </div>
          <p className="muted small" style={{ margin: 0 }}>Giờ theo Asia/Ho_Chi_Minh (UTC+07:00).</p>
          <div className="row">
            <Field name="venue_name" label="Địa điểm (tên)" value={form.venue_name} onChange={set("venue_name")} />
            <Field name="venue_address" label="Địa chỉ" value={form.venue_address} onChange={set("venue_address")} />
          </div>
        </div>
      )}
    </Modal>
  );
}

function PublishDialog({
  event,
  onClose,
  onDone,
  onRefresh,
  toast,
}: {
  event: OrganizerEvent;
  onClose: () => void;
  onDone: () => void;
  onRefresh: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [noTicketType, setNoTicketType] = useState(false);
  const [busy, setBusy] = useState(false);
  const retry = useRetryAfter();
  const [failure, setFailure] = useState<{ message: string } | null>(null);
  const [published, setPublished] = useState(false);

  // 05 §3.3 bước 2: kiểm tra kho vé trước, chỉ cảnh báo, API không chặn publish.
  useEffect(() => {
    request<Paged<AvailabilityItem>>(`/events/${event.id}/availability`)
      .then((data) => setNoTicketType(data.items.length === 0))
      .catch(() => setNoTicketType(true));
  }, [event.id]);

  const submit = async () => {
    if (retry.waiting) return;
    setBusy(true);
    setFailure(null);
    try {
      await request(`/events/${event.id}/publish`, { method: "POST" });
      setPublished(true);
      onRefresh();
      toast.push("Đã publish sự kiện.", "success");
    } catch (err) {
      retry.hold(err);
      setFailure(describeError(err));
      if (err instanceof ApiException && err.code === "CONFLICT") {
        toast.push(describeError(err).message, "error");
        onDone();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Publish ${event.title}`}
      onClose={onClose}
      footer={
        published ? (
          <>
            <Button
              onClick={() => {
                void copyText(`${window.location.origin}/events/${event.slug}`).then((ok) =>
                  toast.push(ok ? "Đã chép link công khai." : "Không chép được link.", ok ? "success" : "error"),
                );
              }}
            >
              Copy link công khai
            </Button>
            <Button variant="primary" onClick={onDone}>
              Xong
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>Không</Button>
            <Button variant="primary" loading={busy} disabled={retry.waiting} onClick={() => void submit()}>
              {busy ? "Đang publish..." : retry.waiting ? `Chờ ${retry.seconds} giây` : "Publish"}
            </Button>
          </>
        )
      }
    >
      {published ? (
        <div className="stack">
          <Banner kind="ok">
            Sự kiện đã công khai tại <span className="mono">/events/{event.slug}</span>.
          </Banner>
          <p className="muted small" style={{ margin: 0 }}>
            Trang công khai có thể chậm vài giây vì <span className="mono">event_snapshot</span> phía Registration
            còn đợi message.
          </p>
        </div>
      ) : (
        <div className="stack">
          <p>Public event sẽ hiển thị cho mọi người và bắt đầu nhận giữ chỗ.</p>
          {noTicketType && (
            <Banner kind="warn">
              Chưa có loại vé. Khách vào sẽ thấy Hết vé cho tới khi bạn thêm vé.
            </Banner>
          )}
          {failure && <ErrorBanner message={failure.message} onRetry={() => void submit()} />}
        </div>
      )}
    </Modal>
  );
}

function CancelDialog({
  event,
  onClose,
  onDone,
  toast,
}: {
  event: OrganizerEvent;
  onClose: () => void;
  onDone: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [failure, setFailure] = useState<{ message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const retry = useRetryAfter();

  const submit = async () => {
    if (!reason.trim()) {
      setError("Trường này không được để trống.");
      focusField("reason");
      return;
    }
    if (retry.waiting) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await request<{ status: string; released?: number; voided?: number; refunded?: number }>(
        `/events/${event.id}/cancel`,
        {
          method: "POST",
          body: { reason: reason.trim() },
        },
      );
      toast.push(`Đã hủy event (${result.status}).`, "success");
      onDone();
    } catch (err) {
      retry.hold(err);
      setFailure(describeError(err));
      // 409: event đã bị hủy (vd. bấm lại sau khi mất phản hồi). Tải lại danh
      // sách, và vì dialog đóng nên lý do phải shown qua Toast.
      if (err instanceof ApiException && err.code === "CONFLICT") {
        toast.push(describeError(err).message, "error");
        onDone();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Hủy ${event.title}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Quay lại</Button>
          <Button variant="danger" loading={busy} disabled={retry.waiting} onClick={() => void submit()}>
            {busy ? "Đang hủy..." : retry.waiting ? `Chờ ${retry.seconds} giây` : "Hủy event"}
          </Button>
        </>
      }
    >
      <ol className="list-plain" style={{ marginBottom: 14 }}>
        <li>Khách đã giữ chỗ sẽ mất chỗ, vé đã bán thành VOIDED.</li>
        <li>Payment sẽ tự hoàn 100% các giao dịch SUCCESS.</li>
        <li>Notification gửi email &quot;BookingCancelled&quot; tới từng người có vé.</li>
      </ol>
      <div className="field">
        <label htmlFor="reason">Lý do hủy *</label>
        <textarea
          id="reason"
          value={reason}
          maxLength={300}
          onChange={(event) => {
            setReason(event.target.value);
            setError(undefined);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "reason-error" : undefined}
          className={cx(error && "input-invalid")}
        />
        <div className="spread">
          {error ? (
            <p className="field-error" id="reason-error">
              {error}
            </p>
          ) : (
            <span />
          )}
          <span className="muted small">{reason.length}/300</span>
        </div>
      </div>
      {failure && <ErrorBanner message={failure.message} onRetry={() => void submit()} />}
      <Badge tone="warn">Hành động này không hoàn tác được</Badge>
    </Modal>
  );
}
