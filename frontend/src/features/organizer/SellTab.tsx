"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { Badge, Banner, Button, Field, Select, Skeleton, focusField } from "@/components/ui";
import { request } from "@/lib/apiClient";
import { ApiException, describeError } from "@/lib/errors";
import { formatDateTime, formatMoney, toDecimal, toInputValue, toRfc3339 } from "@/lib/format";
import type { AvailabilityItem, OrganizerEvent } from "@/lib/types";
import { useRetryAfter } from "./useRetryAfter";
import type { Right } from "./rights";

interface Props {
  events: OrganizerEvent[];
  eventId: string;
  onEventChange: (eventId: string) => void;
  rights: Set<Right>;
  onGoToEvents: () => void;
}

interface TicketTypeForm {
  name: string;
  price: string;
  capacity: string;
  sales_start: string;
  sales_end: string;
}

interface TicketTypePatch {
  price: string;
  capacity: string;
  sales_start: string;
  sales_end: string;
  status: string;
}

export function SellTab({ events, eventId, onEventChange, rights, onGoToEvents }: Props) {
  const toast = useToast();
  const event = events.find((item) => item.id === eventId) ?? null;
  const [editing, setEditing] = useState<AvailabilityItem | null>(null);

  const [rows, setRows] = useState<AvailabilityItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [notPublished, setNotPublished] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);

  const [form, setForm] = useState<TicketTypeForm>({ name: "", price: "", capacity: "50", sales_start: "", sales_end: "" });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof TicketTypeForm, string>>>({});
  const [formError, setFormError] = useState<{ message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const seededFor = useRef("");

  const eventStatus = event?.status ?? null;
  const load = useCallback(async () => {
    if (!eventId) return;
    // Event DRAFT/CANCELLED chưa có event_snapshot ở Registration (chỉ EventPublished mới
    // tạo snapshot), nên gọi availability sẽ trả 404 NOT_FOUND. Chặn trước ở client để
    // hiện thông báo "Publish event trước khi mở bán." thay vì lỗi thô.
    if (eventStatus !== "PUBLISHED") {
      setRows(null);
      setError(null);
      setNotPublished(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setNotPublished(false);
    try {
      const rows = await request<AvailabilityItem[]>(`/events/${eventId}/availability`);
      setRows(rows);
    } catch (err) {
      setRows(null);
      if (err instanceof ApiException && (err.code === "CONFLICT" || err.code === "NOT_FOUND"))
        setNotPublished(true);
      else setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [eventId, eventStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  // 05 §4.2: mặc định mở bán từ bây giờ tới lúc event bắt đầu.
  useEffect(() => {
    if (!event || seededFor.current === event.id) return;
    seededFor.current = event.id;
    setForm((prev) => ({
      ...prev,
      sales_start: toInputValue(new Date().toISOString()),
      sales_end: event.starts_at ? toInputValue(event.starts_at) : prev.sales_end,
    }));
  }, [event]);

  const set = (key: keyof TicketTypeForm) => (value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const validate = (): Partial<Record<keyof TicketTypeForm, string>> => {
    const found: Partial<Record<keyof TicketTypeForm, string>> = {};
    if (!form.name.trim()) found.name = "Trường này không được để trống.";
    else if (form.name.length > 60) found.name = "Tên loại vé tối đa 60 ký tự.";
    const capacity = Number(form.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000) found.capacity = "Capacity là số nguyên 1–100000.";
    if (form.price && !/^\d+$/.test(form.price)) found.price = "Giá là số nguyên VND, để trống nếu miễn phí.";
    if (!form.sales_start) found.sales_start = "Trường này không được để trống.";
    if (!form.sales_end) found.sales_end = "Trường này không được để trống.";
    else if (form.sales_start && new Date(form.sales_end) <= new Date(form.sales_start))
      found.sales_end = "sales_end phải sau sales_start.";
    return found;
  };

  const submit = async () => {
    if (!event) return;
    const found = validate();
    if (Object.keys(found).length > 0) {
      setFieldErrors(found);
      focusField(`tt-${Object.keys(found)[0]}`);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await request(`/events/${event.id}/ticket-types`, {
        method: "POST",
        body: {
          name: form.name.trim(),
          price: toDecimal(form.price || "0"),
          currency: "VND",
          capacity: Number(form.capacity),
          sales_start: toRfc3339(form.sales_start),
          sales_end: toRfc3339(form.sales_end),
        },
      });
      toast.push("Đã thêm loại vé.", "success");
      setForm((prev) => ({ ...prev, name: "", price: "" }));
      await load();
      focusField("tt-name");
    } catch (err) {
      setFormError(describeError(err));
      if (err instanceof ApiException && err.code === "CONFLICT") await load();
    } finally {
      setBusy(false);
    }
  };

  if (events.length === 0) {
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>
          Tổ chức chưa có event nào. Tạo event ở tab Sự kiện trước.
        </p>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="spread">
        <Select label="Event" name="sell-event" value={eventId} onChange={(e) => onEventChange(e.target.value)}>
          {events.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title} · {item.status}
            </option>
          ))}
        </Select>
        <Button size="sm" onClick={() => void load()}>
          Tải lại
        </Button>
      </div>

      {error && (
        <Banner kind="error">
          {error.message}{" "}
          <Button size="sm" onClick={() => void load()}>
            Thử lại
          </Button>
        </Banner>
      )}

      {notPublished && (
        <div className="card stack">
          <Banner kind="warn">Publish event trước khi mở bán.</Banner>
          <div>
            <Button onClick={onGoToEvents}>Về tab Sự kiện</Button>
          </div>
        </div>
      )}

      {!notPublished && !error && (loading || rows === null) && <Skeleton height={160} />}

      {!notPublished && !error && rows && rows.length === 0 && (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Chưa có loại vé. Thêm loại vé đầu tiên bên dưới — khách sẽ thấy Hết vé cho tới khi có loại vé.
          </p>
        </div>
      )}

      {!notPublished && !error && rows && rows.length > 0 && (
        <div className="card table-wrap" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Loại vé</th>
                <th scope="col">Giá</th>
                <th scope="col">Capacity</th>
                <th scope="col">Đã bán / đang giữ</th>
                <th scope="col">Còn lại</th>
                <th scope="col">Cửa bán</th>
                <th scope="col">Trạng thái</th>
                <th scope="col">Hành động</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.ticket_type_id}>
                  <td>{row.name}</td>
                  <td>
                    {formatMoney(row.price, row.currency)}
                    {Number(row.price) === 0 && (
                      <>
                        {" "}
                        <Badge
                          tone="success"
                          title="Miễn phí: khách nhận vé ngay khi giữ chỗ, không qua thanh toán"
                        >
                          không qua thanh toán
                        </Badge>
                      </>
                    )}
                  </td>
                  <td>{row.capacity}</td>
                  <td>
                    {row.sold} / {row.reserved}
                  </td>
                  <td style={{ color: row.available <= 10 ? "var(--danger)" : undefined, fontWeight: 600 }}>
                    {row.available}
                  </td>
                  <td className="small muted">{formatDateTime(row.sales_start)} → {formatDateTime(row.sales_end)}</td>
                  <td>
                    {row.sales_open ? <Badge tone="success">Đang mở</Badge> : <Badge tone="warn">Chưa mở/đã đóng</Badge>}{" "}
                    <Badge tone="muted">{row.status}</Badge>
                  </td>
                  <td>
                    {rights.has("event.update") ? (
                      <Button size="sm" onClick={() => setEditing(row)}>Sửa</Button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <h2>Thêm loại vé</h2>
        {!rights.has("event.update") && (
          <Banner kind="warn">Bạn không có quyền thêm loại vé cho event này.</Banner>
        )}
        {formError && (
          <Banner kind="error">
            {formError.message}
          </Banner>
        )}
        <div className="row">
          <Field
            name="tt-name"
            label="Tên loại vé"
            requiredMark
            maxLength={60}
            value={form.name}
            onChange={set("name")}
            error={fieldErrors.name}
            disabled={!rights.has("event.update")}
          />
          <Field
            name="tt-price"
            label="Giá (VND)"
            inputMode="numeric"
            value={form.price}
            onChange={set("price")}
            error={fieldErrors.price}
            hint="Để trống hoặc 0 = miễn phí"
            disabled={!rights.has("event.update")}
          />
          <Field
            name="tt-capacity"
            label="Capacity"
            requiredMark
            inputMode="numeric"
            value={form.capacity}
            onChange={set("capacity")}
            error={fieldErrors.capacity}
            disabled={!rights.has("event.update")}
          />
        </div>
        <div className="row">
          <Field
            name="tt-sales_start"
            label="Mở bán từ"
            type="datetime-local"
            requiredMark
            value={form.sales_start}
            onChange={set("sales_start")}
            error={fieldErrors.sales_start}
            disabled={!rights.has("event.update")}
          />
          <Field
            name="tt-sales_end"
            label="Đóng bán"
            type="datetime-local"
            requiredMark
            value={form.sales_end}
            onChange={set("sales_end")}
            error={fieldErrors.sales_end}
            disabled={!rights.has("event.update")}
          />
        </div>
        <Button
          variant="primary"
          loading={busy}
          disabled={!rights.has("event.update") || !event || event.status !== "PUBLISHED"}
          onClick={() => void submit()}
        >
          {busy ? "Đang lưu..." : "+ Thêm loại vé"}
        </Button>
        {event && event.status !== "PUBLISHED" && (
          <p className="muted small" style={{ margin: "8px 0 0" }}>
            Nút mở khóa sau khi event ở trạng thái PUBLISHED.
          </p>
        )}
      </div>

      {editing && (
        <EditTicketTypeModal
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
          toast={toast}
        />
      )}
    </div>
  );
}

/** PATCH /ticket-types/{id}: capacity chỉ được tăng (BR-INV-06). */
function EditTicketTypeModal({
  row,
  onClose,
  onSaved,
  toast,
}: {
  row: AvailabilityItem;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  toast: ReturnType<typeof useToast>;
}) {
  const [form, setForm] = useState<TicketTypePatch>({
    price: String(Math.round(Number(row.price) || 0)),
    capacity: String(row.capacity),
    sales_start: toInputValue(row.sales_start),
    sales_end: toInputValue(row.sales_end),
    status: row.status,
  });
  const [errors, setErrors] = useState<Partial<Record<keyof TicketTypePatch, string>>>({});
  const [failure, setFailure] = useState<{ message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const retry = useRetryAfter();

  const set = (key: keyof TicketTypePatch) => (value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const changed = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (toDecimal(form.price || "0") !== row.price) out.price = toDecimal(form.price || "0");
    if (Number(form.capacity) !== row.capacity) out.capacity = Number(form.capacity);
    if (form.sales_start && toRfc3339(form.sales_start) !== row.sales_start)
      out.sales_start = toRfc3339(form.sales_start);
    if (form.sales_end && toRfc3339(form.sales_end) !== row.sales_end)
      out.sales_end = toRfc3339(form.sales_end);
    if (form.status !== row.status) out.status = form.status;
    return out;
  };

  const validate = (): Partial<Record<keyof TicketTypePatch, string>> => {
    const found: Partial<Record<keyof TicketTypePatch, string>> = {};
    if (form.price && !/^\d{1,10}$/.test(form.price)) found.price = "Giá là số nguyên VND, tối đa 10 chữ số.";
    const capacity = Number(form.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000)
      found.capacity = "Capacity là số nguyên 1–100000.";
    else if (capacity < row.capacity)
      found.capacity = `Capacity chỉ được tăng (hiện tại ${row.capacity}).`;
    if (!form.sales_start) found.sales_start = "Trường này không được để trống.";
    if (!form.sales_end) found.sales_end = "Trường này không được để trống.";
    else if (form.sales_start && new Date(form.sales_end) <= new Date(form.sales_start))
      found.sales_end = "sales_end phải sau sales_start.";
    return found;
  };

  const submit = async () => {
    const found = validate();
    if (Object.keys(found).length > 0) {
      setErrors(found);
      focusField(`tt-edit-${Object.keys(found)[0]}`);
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
      await request(`/ticket-types/${row.ticket_type_id}`, { method: "PATCH", body });
      toast.push("Đã cập nhật loại vé.", "success");
      await onSaved();
    } catch (err) {
      retry.hold(err);
      setFailure(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Sửa loại vé ${row.name}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Đóng</Button>
          <Button variant="primary" loading={busy} disabled={retry.waiting} onClick={() => void submit()}>
            {busy ? "Đang lưu..." : retry.waiting ? `Chờ ${retry.seconds} giây` : "Lưu thay đổi"}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Banner kind="warn">
          Đã bán {row.sold} / đang giữ {row.reserved}. Capacity chỉ tăng được, không giảm.
        </Banner>
        {failure && (
          <Banner kind="error">
            {failure.message}{" "}
            <Button size="sm" onClick={() => void submit()}>Thử lại</Button>
          </Banner>
        )}
        <div className="row">
          <Field
            name="tt-edit-price"
            label="Giá (VND)"
            inputMode="numeric"
            value={form.price}
            onChange={set("price")}
            error={errors.price}
            hint="0 = miễn phí"
          />
          <Field
            name="tt-edit-capacity"
            label="Capacity"
            requiredMark
            inputMode="numeric"
            value={form.capacity}
            onChange={set("capacity")}
            error={errors.capacity}
          />
          <Select
            label="Trạng thái"
            name="tt-edit-status"
            value={form.status}
            onChange={(event) => set("status")(event.target.value)}
          >
            <option value="ACTIVE">ACTIVE</option>
            <option value="CLOSED">CLOSED</option>
          </Select>
        </div>
        <div className="row">
          <Field
            name="tt-edit-sales_start"
            label="Mở bán từ"
            type="datetime-local"
            requiredMark
            value={form.sales_start}
            onChange={set("sales_start")}
            error={errors.sales_start}
          />
          <Field
            name="tt-edit-sales_end"
            label="Đóng bán"
            type="datetime-local"
            requiredMark
            value={form.sales_end}
            onChange={set("sales_end")}
            error={errors.sales_end}
          />
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Giờ theo Asia/Ho_Chi_Minh (UTC+07:00).
        </p>
      </div>
    </Modal>
  );
}
