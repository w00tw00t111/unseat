"use client";

// Add field / Edit field dialog. The type is locked once a field exists
// (stored values depend on it), and option values stay fixed while their
// names can change, so renaming "Teams" never breaks old tickets.
//
// A dropdown can depend on another dropdown (Make → Model → Color). That's
// chosen when the field is made and locked after, like the type. A child's
// options each sit under one parent option: pick the parent at the top of
// the list to see and add its options, or paste a whole list at once.

import { ClipboardPaste, Plus, Trash2 } from "lucide-react";
import { useId, useMemo, useState, useTransition } from "react";
import { archiveFieldAction, saveFieldAction } from "@/app/(app)/settings/fields/actions";
import { Input, Label, Select } from "@/components/shell/form-controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { possibleParents } from "@/lib/fields/chain";
import { parsePastedOptions } from "@/lib/fields/paste";
import type { FieldDefinitionDto } from "@/lib/services/fields";
import { cn } from "@/lib/utils";
import { defaultSensitive, FLAGS, OPTION_TYPES, TYPE_LABEL, type FlagKey } from "./field-types";

type OptionDraft = { id: string; value?: string; label: string; parent?: string };

let nextOptionId = 0;
const optionDraft = (option?: { value?: string; label: string; parent?: string }): OptionDraft => ({
  id: `o${nextOptionId++}`,
  value: option?.value,
  label: option?.label ?? "",
  parent: option?.parent,
});

const BUTTON =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9";

export function FieldDialog({
  field,
  fields,
  open,
  onOpenChange,
  onDone,
}: {
  /** null to add a new field. */
  field: FieldDefinitionDto | null;
  /** The other active fields, to offer as "Depends on". */
  fields: FieldDefinitionDto[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (message: string) => void;
}) {
  const ids = useId();
  const [label, setLabel] = useState(field?.label ?? "");
  const [description, setDescription] = useState(field?.description ?? "");
  const [type, setType] = useState<FieldDefinitionDto["type"]>(field?.type ?? "dropdown");
  const [options, setOptions] = useState<OptionDraft[]>(
    field?.options.length ? field.options.map(optionDraft) : [optionDraft(), optionDraft()],
  );
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>({
    aiFillable: field?.aiFillable ?? true,
    requiredToResolve: field?.requiredToResolve ?? false,
    requiredForAgents: field?.requiredForAgents ?? false,
    visibleToRequester: field?.visibleToRequester ?? false,
    editableByRequester: field?.editableByRequester ?? false,
    sensitive: field?.sensitive ?? defaultSensitive(field?.type ?? "dropdown"),
  });
  /** Until the admin flips "Personal data" on a new field, it follows the type's default. */
  const [sensitiveTouched, setSensitiveTouched] = useState(Boolean(field));
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [pending, start] = useTransition();
  const [dependsOn, setDependsOn] = useState(field?.dependsOn ?? "");
  const parentField = fields.find((f) => f.key === dependsOn);
  /** The parent option whose child options are shown, for a dependent field. */
  const [parentFilter, setParentFilter] = useState(parentField?.options[0]?.value ?? "");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const candidates = possibleParents(fields.filter((f) => f.id !== field?.id));
  const isChild = Boolean(parentField);

  const usesOptions = OPTION_TYPES.has(type);
  const shown = isChild ? options.filter((o) => o.parent === parentFilter) : options;
  const paste = useMemo(
    () =>
      parentField && pasteText.trim()
        ? parsePastedOptions(
            pasteText,
            parentField.options,
            options.filter((o) => o.label.trim()).map((o) => ({ value: o.value ?? "", label: o.label, parent: o.parent })),
          )
        : null,
    [parentField, pasteText, options],
  );

  const chooseParentField = (key: string) => {
    setDependsOn(key);
    const first = fields.find((f) => f.key === key)?.options[0]?.value ?? "";
    setParentFilter(first);
    setOptions([optionDraft(key ? { label: "", parent: first } : undefined)]);
    setPasteOpen(false);
    clearIssue("dependsOn");
    clearIssue("options");
  };

  const addPasted = () => {
    if (!paste || paste.add.length === 0) return;
    setOptions((list) => [...list.filter((o) => o.label.trim()), ...paste.add.map((o) => optionDraft(o))]);
    setPasteText("");
    setPasteOpen(false);
    clearIssue("options");
  };
  // An error goes away as soon as its input is edited, so it never describes old text.
  const clearIssue = (key: string) =>
    setIssues((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });

  const submit = () =>
    start(async () => {
      const result = await saveFieldAction({
        id: field?.id,
        label,
        description,
        type,
        // Blank rows are ignored, so an extra empty row never blocks saving.
        options: usesOptions
          ? options.filter((o) => o.label.trim()).map((o) => ({ value: o.value, label: o.label, parent: isChild ? o.parent : undefined }))
          : [],
        // Only sent when the field is made; it can't change after.
        dependsOn: field ? undefined : type === "dropdown" && dependsOn ? dependsOn : null,
        ...flags,
      });
      if (result.ok) {
        onDone(result.message);
        onOpenChange(false);
      } else {
        setIssues(result.issues);
        setError(Object.keys(result.issues).length ? "" : result.message);
      }
    });

  const archive = () =>
    start(async () => {
      if (!field) return;
      const result = await archiveFieldAction(field.id, field.label);
      if (result.ok) {
        onDone(result.message);
        onOpenChange(false);
      } else setError(result.message);
    });

  const setFlag = (key: FlagKey, on: boolean) => {
    if (key === "sensitive") setSensitiveTouched(true);
    setFlags((current) => ({
      ...current,
      [key]: on,
      // Requesters can't edit what they can't see; and hiding it stops editing too.
      ...(key === "editableByRequester" && on ? { visibleToRequester: true } : {}),
      ...(key === "visibleToRequester" && !on ? { editableByRequester: false } : {}),
    }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">{field ? `Edit "${field.label}"` : "Add a field"}</DialogTitle>
          <DialogDescription>
            {field ? (
              <>
                Key <code className="font-mono text-[0.8rem] text-foreground">{field.key}</code> stays the same, so filters, reports and
                workflows keep working.
              </>
            ) : (
              "Fields appear on every ticket. Agents, workflows and the AI can fill them, and you can filter and report on them."
            )}
          </DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-label`}>Name</Label>
            <Input
              id={`${ids}-label`}
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                clearIssue("label");
              }}
              placeholder="e.g. Affected app"
              aria-invalid={Boolean(issues.label)}
              aria-describedby={issues.label ? `${ids}-label-error` : undefined}
              autoFocus
            />
            {issues.label && (
              <p id={`${ids}-label-error`} className="text-[0.8rem] text-destructive">
                {issues.label}
              </p>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-type`}>Type</Label>
            <Select
              id={`${ids}-type`}
              value={type}
              disabled={Boolean(field)}
              onChange={(e) => {
                const next = e.target.value as FieldDefinitionDto["type"];
                setType(next);
                if (!sensitiveTouched) setFlags((current) => ({ ...current, sensitive: defaultSensitive(next) }));
              }}
              aria-describedby={`${ids}-type-hint`}
            >
              {Object.entries(TYPE_LABEL).map(([value, text]) => (
                <option key={value} value={value}>{text}</option>
              ))}
            </Select>
            <p id={`${ids}-type-hint`} className="text-[0.8rem] text-muted-foreground">
              {field ? "The type can't change once tickets may use it." : "You can't change this later."}
            </p>
            {issues.type && <p className="text-[0.8rem] text-destructive">{issues.type}</p>}
          </div>

          {type === "dropdown" && (field ? Boolean(field.dependsOn) : candidates.length > 0) && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${ids}-depends`}>Depends on</Label>
              <Select
                id={`${ids}-depends`}
                value={dependsOn}
                disabled={Boolean(field)}
                onChange={(e) => chooseParentField(e.target.value)}
                aria-describedby={`${ids}-depends-hint`}
              >
                <option value="">Nothing (a list on its own)</option>
                {(field ? fields.filter((f) => f.key === field.dependsOn) : candidates).map((f) => (
                  <option key={f.key} value={f.key}>{f.label}</option>
                ))}
              </Select>
              <p id={`${ids}-depends-hint`} className="text-[0.8rem] text-muted-foreground">
                {field
                  ? "This can't change once the field exists."
                  : "Its options then depend on the other field's value, like Model on Make. You can't change this later."}
              </p>
              {issues.dependsOn && <p className="text-[0.8rem] text-destructive">{issues.dependsOn}</p>}
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-description`}>Helps the AI fill this field</Label>
            <textarea
              id={`${ids}-description`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="e.g. The app the requester has trouble with. Leave empty if it isn't about one app."
              className="block w-full resize-y rounded-lg border bg-card px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </div>

          {usesOptions && (
            <fieldset className="grid gap-2">
              <legend className="mb-1.5 text-[0.82rem]">Options</legend>
              {parentField && (
                <div className="grid gap-1.5">
                  <Label htmlFor={`${ids}-parent-filter`}>
                    {parentField.label}
                  </Label>
                  <Select id={`${ids}-parent-filter`} value={parentFilter} onChange={(e) => setParentFilter(e.target.value)}>
                    {parentField.options.map((o) => {
                      const n = options.filter((d) => d.parent === o.value && d.label.trim()).length;
                      return (
                        <option key={o.value} value={o.value}>
                          {o.label} ({n})
                        </option>
                      );
                    })}
                  </Select>
                </div>
              )}
              {isChild && shown.length === 0 && (
                <p className="text-[0.8rem] text-muted-foreground">
                  No options under {parentField?.options.find((o) => o.value === parentFilter)?.label} yet.
                </p>
              )}
              <ul className="grid gap-1.5">
                {shown.map((option, index) => (
                  <li key={option.id} className="flex items-center gap-1.5">
                    <label htmlFor={`${ids}-${option.id}`} className="sr-only">
                      Option {index + 1}
                    </label>
                    <Input
                      id={`${ids}-${option.id}`}
                      value={option.label}
                      onChange={(e) => {
                        setOptions((list) => list.map((o) => (o.id === option.id ? { ...o, label: e.target.value } : o)));
                        clearIssue("options");
                      }}
                      placeholder={`Option ${index + 1}`}
                      className="flex-1"
                    />
                    <button
                      type="button"
                      aria-label={`Remove option ${option.label || index + 1}`}
                      onClick={() => setOptions((list) => list.filter((o) => o.id !== option.id))}
                      disabled={!isChild && options.length <= 1}
                      className="press grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40 sm:size-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                    >
                      <Trash2 aria-hidden className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setOptions((list) => [...list, optionDraft(isChild ? { label: "", parent: parentFilter } : undefined)])}
                  className={cn(BUTTON, "border bg-card px-3 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}
                >
                  <Plus aria-hidden className="size-4" />
                  Add option
                </button>
                {parentField && (
                  <button
                    type="button"
                    aria-expanded={pasteOpen}
                    aria-controls={`${ids}-paste`}
                    onClick={() => setPasteOpen((v) => !v)}
                    className={cn(BUTTON, "px-3 text-link [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10")}
                  >
                    <ClipboardPaste aria-hidden className="size-4" />
                    Paste list…
                  </button>
                )}
              </div>
              {parentField && pasteOpen && (
                <div id={`${ids}-paste`} className="grid gap-2 rounded-lg border bg-background p-3">
                  <Label htmlFor={`${ids}-paste-text`}>One option per line: {parentField.label}, option</Label>
                  <textarea
                    id={`${ids}-paste-text`}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    rows={5}
                    autoFocus
                    aria-describedby={`${ids}-paste-preview`}
                    placeholder={`${parentField.options[0]?.label ?? "Parent"}, First option\n${parentField.options[0]?.label ?? "Parent"}, Second option`}
                    className="block w-full resize-y rounded-lg border bg-card px-3 py-2 font-mono text-[0.8rem] leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                  <div id={`${ids}-paste-preview`} aria-live="polite" className="grid gap-1 text-[0.8rem]">
                    {paste && (
                      <p className="text-foreground">
                        {paste.summary}
                        {paste.duplicates > 0 && (
                          <span className="text-muted-foreground">
                            {" "}
                            · {paste.duplicates} already there, skipped
                          </span>
                        )}
                      </p>
                    )}
                    {paste?.errors.length ? (
                      <ul className="grid gap-0.5 text-destructive">
                        {paste.errors.map((e) => (
                          <li key={e}>{e}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={addPasted}
                      disabled={!paste || paste.add.length === 0}
                      className={cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}
                    >
                      Add {paste?.add.length ?? 0} {paste?.add.length === 1 ? "option" : "options"}
                    </button>
                    <button type="button" onClick={() => setPasteOpen(false)} className={cn(BUTTON, "text-muted-foreground")}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {issues.options && <p className="text-[0.8rem] text-destructive">{issues.options}</p>}
            </fieldset>
          )}

          <fieldset className="grid gap-1 rounded-lg border bg-background p-1">
            <legend className="sr-only">Behaviour</legend>
            {FLAGS.map((flag) => (
              <div key={flag.key} className="flex min-h-11 items-center justify-between gap-4 rounded-md px-3 py-2">
                <div className="min-w-0">
                  <span id={`${ids}-${flag.key}`} className="block text-[0.85rem] font-medium">
                    {flag.label}
                  </span>
                  <span id={`${ids}-${flag.key}-hint`} className="block text-[0.78rem] leading-snug text-muted-foreground">
                    {flag.hint}
                  </span>
                </div>
                <Switch
                  checked={flags[flag.key]}
                  onCheckedChange={(on) => setFlag(flag.key, on)}
                  aria-labelledby={`${ids}-${flag.key}`}
                  aria-describedby={`${ids}-${flag.key}-hint`}
                />
              </div>
            ))}
          </fieldset>

          <p role="status" aria-live="polite" className="text-[0.8rem] text-destructive empty:hidden">
            {error}
          </p>

          <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
            {field && !field.archived ? (
              confirmArchive ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[0.8rem] text-muted-foreground">Hide it from tickets?</span>
                  <button type="button" onClick={archive} disabled={pending} className={cn(BUTTON, "bg-destructive/10 text-destructive [@media(hover:hover)_and_(pointer:fine)]:hover:bg-destructive/20")}>
                    Archive field
                  </button>
                  <button type="button" onClick={() => setConfirmArchive(false)} className={cn(BUTTON, "text-muted-foreground")}>
                    Keep it
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmArchive(true)}
                  className={cn(BUTTON, "text-destructive [@media(hover:hover)_and_(pointer:fine)]:hover:bg-destructive/10")}
                >
                  Archive field
                </button>
              )
            ) : (
              <span />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <button type="button" onClick={() => onOpenChange(false)} className={cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>
                Cancel
              </button>
              <button type="submit" disabled={pending} className={cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}>
                {pending ? "Saving…" : field ? "Save field" : "Add field"}
              </button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
