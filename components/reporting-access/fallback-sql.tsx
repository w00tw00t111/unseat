// When the app's database user can't create roles, the admin runs the same
// SQL by hand. The database name is filled in; the password is a placeholder.

import { CopyButton } from "@/components/copy-button";
import { CARD } from "./styles";

export function FallbackSql({ sql }: { sql: string }) {
  return (
    <section aria-labelledby="reporting-fallback-heading" className="mt-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="max-w-xl">
          <h3 id="reporting-fallback-heading" className="text-[0.95rem] font-medium">
            Set it up by hand
          </h3>
          <p className="mt-0.5 text-[0.82rem] text-muted-foreground">
            The app&apos;s database user isn&apos;t allowed to create logins. Replace the placeholder password with a long random
            one, then run this as the database server&apos;s admin.
          </p>
        </div>
        <CopyButton value={sql} label="Copy SQL" />
      </div>
      <pre
        aria-label="SQL to create the reporting login"
        tabIndex={0}
        className={`${CARD} mt-2.5 overflow-x-auto px-3 py-2.5 font-mono text-[0.76rem] leading-relaxed outline-none focus-visible:ring-3 focus-visible:ring-ring/50`}
      >
        {sql}
      </pre>
      <ul className="mt-2.5 grid gap-1 text-[0.8rem] text-muted-foreground">
        <li>
          <span className="font-medium text-foreground">Neon:</span> the SQL Editor in the Neon console, as the project owner.
        </li>
        <li>
          <span className="font-medium text-foreground">Docker:</span>{" "}
          <code className="font-mono text-[0.76rem]">docker compose exec db psql -U unseat</code>
        </li>
        <li>
          <span className="font-medium text-foreground">Azure Database for PostgreSQL:</span> Azure Data Studio or{" "}
          <code className="font-mono text-[0.76rem]">psql</code>, signed in as the server admin.
        </li>
      </ul>
    </section>
  );
}
