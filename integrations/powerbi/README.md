# Unseat starter model for Power BI

`unseat-starter/` is a Power BI project (PBIP): the semantic model is plain
text (TMDL files) and the report is a folder of JSON files, so changes show
up in Git like code. It's the same model as the
[written model guide](../../docs/power-bi-model-guide.md). How to connect
Power BI to Unseat is in [docs/power-bi.md](../../docs/power-bi.md).

```
unseat-starter/
  Unseat.pbip                    open this in Power BI Desktop
  Unseat.SemanticModel/
    definition.pbism
    definition/
      model.tmdl                 model settings and the list of tables
      expressions.tmdl           the Server and Database parameters
      relationships.tmdl         the star schema
      tables/*.tmdl              one file per reporting view, with its columns;
                                 tickets.tmdl also holds every measure
  Unseat.Report/
    definition.pbir              points the report at the model
    definition/pages/            Overview, SLA, Agents and departments,
                                 AI and KB, Custom fields
```

## Open it

1. Install or update Power BI Desktop (Windows).
2. If your Desktop is older and asks you to turn it on, enable **File ›
   Options and settings › Options › Preview features › Power BI Project
   (.pbip) save option**, and restart Desktop.
3. Open `unseat-starter/Unseat.pbip`.
4. **Home › Transform data › Edit parameters**: set **Server** (for example
   `ep-cool-name-123456.eu-central-1.aws.neon.tech:5432`) and **Database**
   (`unseat`), from Settings › Reporting in Unseat.
5. **Refresh**, and sign in with *Database* credentials as
   the User shown in Settings › Reporting (`unseat_reporting_<database>`).

Desktop adds its own working files next to the project (`.pbi/` folders
with a cache and local settings); `unseat-starter/.gitignore` keeps them out
of Git.

## Change it

Don't edit the files under `unseat-starter/` by hand. They're written by
[`build-starter.mjs`](build-starter.mjs) from the reporting catalog
(`lib/reporting/catalog.ts`), so every column matches a real view:

```
npm run powerbi:starter
```

That also rewrites the measures section of the model guide.
`lib/reporting/powerbi-starter.test.ts` (part of `npm test`) fails if the
project, the catalog and the guide disagree. Needs Node 22.18 or later.

Visual polish (colours, layout, extra visuals) is easiest in Desktop. If you
change the report in Desktop and save, copy the report folder changes back
deliberately; re-running the script resets the report pages.

## Release a template (.pbit)

A `.pbit` is the model and report without data. Power BI asks for Server
and Database when someone opens it, so it's the easiest thing to hand to a
new user.

1. Open `Unseat.pbip` in Desktop, point it at an install with sample data,
   refresh, and check every page against `/reports` for the same dates
   ([Check your numbers](../../docs/power-bi-model-guide.md#7-check-your-numbers)).
2. **File › Export › Power BI template** (or **File › Save as** with the type
   *Power BI template files (*.pbit)*), and name it `Unseat.pbit`. Add a short description when asked (for example "Enter
   the Server and Database from Settings › Reporting").
3. Attach `Unseat.pbit` to the GitHub release.
