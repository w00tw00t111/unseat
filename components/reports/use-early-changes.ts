"use client";

import { useEffect, type RefObject } from "react";

/**
 * The Reports filters submit as soon as a dropdown changes. A dropdown
 * changed before the page finished loading (its onChange wasn't attached
 * yet) would otherwise do nothing, so on load this submits the form if any
 * of its dropdowns no longer shows the value the page was rendered with.
 */
export function useSubmitEarlyChanges(form: RefObject<HTMLFormElement | null>) {
  useEffect(() => {
    const changed = [...(form.current?.querySelectorAll("select") ?? [])].some((select) =>
      [...select.options].some((option) => option.selected !== option.defaultSelected),
    );
    if (changed) form.current?.requestSubmit();
  }, [form]);
}
