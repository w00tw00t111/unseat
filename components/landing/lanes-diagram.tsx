// How a ticket flows: one input (email), one step that reads it (triage),
// three ways out. Small dots run along the lines to show the direction.
//
// Two drawings of the same flow: left to right on wide screens, top to
// bottom on phones, where the wide one would shrink its text below reading
// size. CSS shows one of them.

const LANES = [
  { title: "Answers from your KB", note: "only with auto-send on" },
  { title: "Writes a draft", note: "an agent reviews it" },
  { title: "Hands off", note: "to the right person" },
];

const TITLE =
  "Email comes in, triage reads it, then the ticket is answered from the knowledge base, gets a draft for an agent, or is handed to a person.";

type Box = {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  note: string[];
  accent?: boolean;
};

/** One labelled box: a title and one or two short mono lines under it. */
function FlowBox({ x, y, w, h, title, note, accent = false }: Box) {
  return (
    <g>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx="10"
        strokeWidth="1.5"
        className={accent ? "fill-primary/10 stroke-primary" : "fill-background stroke-border"}
      />
      <text x={x + 16} y={y + 24} className="fill-foreground text-[14px] font-medium">
        {title}
      </text>
      {note.map((line, i) => (
        <text key={line} x={x + 16} y={y + 42 + i * 16} className="mono fill-muted-foreground text-[11px]">
          {line}
        </text>
      ))}
    </g>
  );
}

/** The grey lines, with the moving dots drawn over them in the accent colour. */
function Lines({ paths }: { paths: string[] }) {
  return (
    <>
      <g fill="none" strokeWidth="1.5" className="stroke-border">
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <g fill="none" strokeWidth="3" className="stroke-primary dark:stroke-link">
        {paths.map((d) => (
          <path key={d} className="lane-pulse" d={d} />
        ))}
      </g>
    </>
  );
}

export function LanesDiagram() {
  return (
    <>
      {/* Wide screens: left to right. */}
      <svg viewBox="0 0 640 320" role="img" aria-label={TITLE} className="hidden h-auto w-full lg:block">
        <Lines paths={["M130 160 H215", "M365 160 C410 160 405 48 450 48", "M365 160 H450", "M365 160 C410 160 405 272 450 272"]} />
        <FlowBox x={1} y={130} w={129} h={60} title="Email in" note={["help@ your domain"]} />
        <FlowBox x={215} y={110} w={150} h={100} title="Triage" note={["category, priority", "and your fields"]} accent />
        {LANES.map((lane, i) => (
          <FlowBox key={lane.title} x={450} y={20 + i * 112} w={189} h={56} title={lane.title} note={[lane.note]} />
        ))}
      </svg>

      {/* Phones: top to bottom, the three outcomes off one spine. */}
      <svg viewBox="0 0 320 430" role="img" aria-label={TITLE} className="mx-auto block h-auto w-full max-w-sm lg:hidden">
        <Lines paths={["M160 56 V96", "M160 196 V216 H16 V264 H40", "M160 196 V216 H16 V332 H40", "M160 196 V216 H16 V400 H40"]} />
        <FlowBox x={90} y={1} w={140} h={55} title="Email in" note={["help@ your domain"]} />
        <FlowBox x={70} y={96} w={180} h={100} title="Triage" note={["category, priority", "and your fields"]} accent />
        {LANES.map((lane, i) => (
          <FlowBox key={lane.title} x={40} y={236 + i * 68} w={279} h={56} title={lane.title} note={[lane.note]} />
        ))}
      </svg>
    </>
  );
}
