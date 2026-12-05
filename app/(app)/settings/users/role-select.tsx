"use client";

// Changes someone's role straight away. "No access" turns them back into a
// requester: their sessions end and they can't sign in.

import { useState, useTransition } from "react";
import { Select } from "@/components/shell/form-controls";
import { changeRoleAction } from "./actions";

type Role = "admin" | "agent" | "requester";

export function RoleSelect({ userId, role, name }: { userId: string; role: Role; name: string }) {
  const [value, setValue] = useState<Role>(role);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function change(next: Role) {
    const previous = value;
    setValue(next);
    setError(null);
    startTransition(async () => {
      const result = await changeRoleAction(userId, next);
      if (result.error) {
        setValue(previous);
        setError(result.error);
      }
    });
  }

  return (
    <div className="grid justify-items-end gap-1">
      <Select
        aria-label={`Role for ${name}`}
        value={value}
        disabled={pending}
        onChange={(e) => change(e.target.value as Role)}
        className="w-36"
      >
        <option value="admin">Admin</option>
        <option value="agent">Agent</option>
        <option value="requester">No access</option>
      </Select>
      {error && (
        <p role="alert" className="max-w-56 text-right text-[0.75rem] leading-snug text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
