"use client";

// The formatting bar above the reply editor.
//
// Keyboard: it's one Tab stop (role="toolbar"). Arrow keys, Home and End move
// between buttons, as screen-reader users expect from a toolbar. Each button
// says what it does ("Make text bold") and whether it's on (aria-pressed);
// the tooltip shows its shortcut.

import { useEditorState, type Editor } from "@tiptap/react";
import { BookmarkPlus, Bold, Code, ImagePlus, Italic, Link2, List, ListOrdered, MessageSquareText, Paperclip, Quote, SquareCode, Underline } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

type Button = {
  key: string;
  label: string;
  shortcut?: string;
  icon: ReactNode;
  active?: boolean;
  run: () => void;
  disabled?: boolean;
};

export function EditorToolbar({
  editor,
  disabled,
  canAttach,
  onPickImage,
  onPickFiles,
  linkOpen,
  onLinkOpenChange,
  onCanned,
  onSaveCanned,
}: {
  editor: Editor;
  disabled?: boolean;
  /** False when the install has no file storage: the image and attach buttons are left out. */
  canAttach: boolean;
  onPickImage: () => void;
  onPickFiles: () => void;
  /** The link form's open state lives in the editor, so Ctrl/Cmd+K in the text can open it too. */
  linkOpen: boolean;
  onLinkOpenChange: (open: boolean) => void;
  /** Opens the canned responses picker; left out, there's no button. */
  onCanned?: () => void;
  /** Saves the text as a canned response; null shows the button disabled (nothing written yet). */
  onSaveCanned?: (() => void) | null;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      bulletList: e.isActive("bulletList"),
      orderedList: e.isActive("orderedList"),
      blockquote: e.isActive("blockquote"),
      code: e.isActive("code"),
      codeBlock: e.isActive("codeBlock"),
      link: e.isActive("link"),
    }),
  });
  const bar = useRef<HTMLDivElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);

  const chain = () => editor.chain().focus();
  const buttons: (Button | "divider")[] = [
    { key: "bold", label: "Make text bold", shortcut: `${MOD}B`, icon: <Bold />, active: state.bold, run: () => chain().toggleBold().run() },
    { key: "italic", label: "Make text italic", shortcut: `${MOD}I`, icon: <Italic />, active: state.italic, run: () => chain().toggleItalic().run() },
    { key: "underline", label: "Underline text", shortcut: `${MOD}U`, icon: <Underline />, active: state.underline, run: () => chain().toggleUnderline().run() },
    "divider",
    { key: "bullets", label: "Start a bulleted list", shortcut: `${MOD}Shift+8`, icon: <List />, active: state.bulletList, run: () => chain().toggleBulletList().run() },
    { key: "numbers", label: "Start a numbered list", shortcut: `${MOD}Shift+7`, icon: <ListOrdered />, active: state.orderedList, run: () => chain().toggleOrderedList().run() },
    { key: "quote", label: "Quote text", shortcut: `${MOD}Shift+B`, icon: <Quote />, active: state.blockquote, run: () => chain().toggleBlockquote().run() },
    { key: "code", label: "Format as code", shortcut: `${MOD}E`, icon: <Code />, active: state.code, run: () => chain().toggleCode().run() },
    { key: "codeBlock", label: "Add a code block", shortcut: `${MOD}Alt+C`, icon: <SquareCode />, active: state.codeBlock, run: () => chain().toggleCodeBlock().run() },
    "divider",
    { key: "link", label: state.link ? "Edit the link" : "Add a link", shortcut: `${MOD}K`, icon: <Link2 />, active: state.link, run: () => onLinkOpenChange(true) },
    ...(canAttach
      ? [
          { key: "image", label: "Insert an image", icon: <ImagePlus />, run: onPickImage },
          { key: "attach", label: "Attach a file", icon: <Paperclip />, run: onPickFiles },
        ]
      : []),
    ...(onCanned ? ["divider" as const, { key: "canned", label: "Insert a canned response", shortcut: `${MOD}/`, icon: <MessageSquareText />, run: onCanned }] : []),
    ...(onSaveCanned !== undefined
      ? [{ key: "save-canned", label: "Save as canned response", icon: <BookmarkPlus />, run: () => onSaveCanned?.(), disabled: onSaveCanned === null }]
      : []),
  ];
  const real = buttons.filter((b): b is Button => b !== "divider");

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, Home: -Infinity, End: Infinity };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const step = moves[event.key];
    const next = step === -Infinity ? 0 : step === Infinity ? real.length - 1 : (focusIndex + step + real.length) % real.length;
    setFocusIndex(next);
    bar.current?.querySelectorAll<HTMLButtonElement>("button[data-tool]")[next]?.focus();
  };

  let index = -1;
  return (
    <div>
      <div
        ref={bar}
        role="toolbar"
        aria-label="Formatting"
        aria-disabled={disabled || undefined}
        onKeyDown={onKeyDown}
        className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
      >
        {buttons.map((b, i) => {
          if (b === "divider") return <span key={`d${i}`} aria-hidden className="mx-1 h-5 w-px bg-border" />;
          index += 1;
          const mine = index;
          return (
            <button
              key={b.key}
              type="button"
              data-tool
              tabIndex={mine === focusIndex ? 0 : -1}
              aria-label={b.label}
              aria-pressed={b.active === undefined ? undefined : b.active}
              aria-keyshortcuts={b.shortcut?.replace("⌘", "Meta+").replace("Ctrl+", "Control+")}
              title={b.shortcut ? `${b.label} (${b.shortcut})` : b.label}
              disabled={disabled || b.disabled}
              onFocus={() => setFocusIndex(mine)}
              // Keep the text selection in the editor when a button is clicked.
              onMouseDown={(e) => e.preventDefault()}
              onClick={b.run}
              className={cn(
                "press grid size-11 place-items-center rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:size-8 [&_svg]:size-4",
                b.active ? "bg-secondary text-foreground" : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
              )}
            >
              {b.icon}
            </button>
          );
        })}
      </div>
      {linkOpen && <LinkForm editor={editor} onClose={() => onLinkOpenChange(false)} />}
    </div>
  );
}

/**
 * Add or change the link on the selected text. A row under the toolbar, not a
 * floating popover: it never covers the text and works the same on phones.
 */
function LinkForm({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const current = (editor.getAttributes("link").href as string | undefined) ?? "";
  const [href, setHref] = useState(current);
  const [problem, setProblem] = useState<string | null>(null);

  const close = () => {
    onClose();
    editor.commands.focus();
  };
  const save = () => {
    const value = href.trim();
    if (!value) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      onClose();
      return;
    }
    // A bare address like help.example/vpn gets https:// in front.
    const withScheme = /^(https?:|mailto:)/i.test(value) ? value : value.includes("@") && !value.includes("/") ? `mailto:${value}` : `https://${value}`;
    if (!/^(https?:\/\/[^\s]+|mailto:[^\s@]+@[^\s@]+)$/i.test(withScheme)) {
      setProblem("Enter a web address or an email address.");
      return;
    }
    const chain = editor.chain().focus().extendMarkRange("link");
    // With nothing selected, insert the address itself as the link text.
    if (editor.state.selection.empty && !editor.isActive("link")) chain.insertContent({ type: "text", text: value, marks: [{ type: "link", attrs: { href: withScheme } }] }).run();
    else chain.setLink({ href: withScheme }).run();
    onClose();
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-secondary/40 px-2 py-1.5">
      <label htmlFor="reply-link" className="text-[0.78rem] text-muted-foreground">
        Link
      </label>
      <input
        id="reply-link"
        // The form opens because the agent asked for it, so it takes focus.
        autoFocus
        value={href}
        onChange={(e) => {
          setHref(e.target.value);
          setProblem(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
        placeholder="https://help.example/vpn"
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? "reply-link-problem" : undefined}
        className="h-11 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-[0.85rem] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8"
      />
      <button type="button" onClick={save} className="press h-11 rounded-md bg-primary px-3 text-[0.8rem] font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8">
        {current ? "Update link" : "Add link"}
      </button>
      {current && (
        <button
          type="button"
          onClick={() => {
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
            onClose();
          }}
          className="press h-11 rounded-md px-3 text-[0.8rem] font-medium text-link outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
        >
          Remove link
        </button>
      )}
      <button type="button" onClick={close} className="press h-11 rounded-md px-3 text-[0.8rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8">
        Cancel
      </button>
      {problem && (
        <p id="reply-link-problem" role="alert" className="w-full text-[0.75rem] text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
