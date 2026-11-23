/** UUID cho Idempotency-Key (00 §5): sinh một lần cho mỗi lần user bấm giữ chỗ. */
export function idKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Idempotency-Key theo ý định (00 §5): gửi lại đúng request cũ thì dùng lại key
 * để server trả kết quả lần đầu; đổi request (lý do khác, form khác) là ý định
 * mới nên key mới.
 */
export function intentKeys(newKey: () => string = idKey) {
  let last: { body: string; key: string } | null = null;
  return (body: unknown): string => {
    const json = JSON.stringify(body ?? null);
    if (!last || last.body !== json) last = { body: json, key: newKey() };
    return last.key;
  };
}
