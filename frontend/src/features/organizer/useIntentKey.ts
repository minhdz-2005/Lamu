"use client";
import { useState } from "react";
import { intentKeys } from "@/lib/idKey";

/** One key per user intent for a dialog's lifetime; see intentKeys (00 §5). */
export function useIntentKey() {
  return useState(() => intentKeys())[0];
}
