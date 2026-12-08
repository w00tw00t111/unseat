// A person's first letter in a small circle: the ticket's people and who
// else has the ticket open.

export function Initial({ name }: { name: string }) {
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-[0.72rem] font-medium text-muted-foreground">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
