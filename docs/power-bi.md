# Power BI and Unseat

Unseat's numbers can go straight into Power BI. You connect Power BI
Desktop to the database, sign in with a read-only login, and load the
`reporting` views. There's a ready-made starter model with the same numbers
as the Reports page, and a [guide to building the model by hand](power-bi-model-guide.md).

Two ways to connect:

| | Database connection (now) | Web feed, OData (coming with the v1.5 API) |
| --- | --- | --- |
| How | Power BI's PostgreSQL connector, read-only reporting login | HTTPS to your Unseat address with an API key |
| Needs | The database reachable from Power BI | Only your Unseat address |
| Best for | Vercel with Neon, Azure, analysts | Docker behind a firewall, locked-down databases, MSPs |

Both read the same views, so the numbers match each other and `/reports`.
The rest of this page is about the database connection.

## 1. Before you start

An admin opens **Settings › Reporting** and clicks **Create reporting
access**. Copy the password (it's shown once) and keep the page open: it
shows the **Server**, **Database** and **User** to type into Power BI.
[Reporting views](reporting-views.md#1-turn-on-reporting-access) explains
the page, including what to do if Unseat can't create the login itself.

You need Power BI Desktop on Windows. It already includes the PostgreSQL
driver (Npgsql), so there's nothing else to install. If someone installed
a different Npgsql on that computer, it takes over from the built-in one,
and Npgsql 4.1 and later don't work with Power BI; uninstall it.

## 2. Connect from Power BI Desktop

1. **Home › Get data › More… › PostgreSQL database**.
2. **Server**: paste the Server from Settings › Reporting (it ends in
   `:5432`). **Database**: paste the Database (usually `unseat`).
3. **Data Connectivity mode**: **Import** (see the next section).
4. When asked to sign in, choose **Database**, enter the User from Settings
   › Reporting (`unseat_reporting_<database>`) and the password, and click **Connect**.
5. In the Navigator, open the `reporting` schema and tick the views you
   want. [The model guide](power-bi-model-guide.md#2-load-these-views)
   lists which ones and why. Click **Transform data** if you want to check
   types first, or **Load**.

The `reporting_pii` views also appear, but they say "permission denied"
until an admin shares personal data.

Or skip the clicking and use the starter model (section 5).

## 3. Import or DirectQuery

**Use Import with scheduled refresh.** Power BI copies the data into the
report and refreshes it on a schedule (up to eight times a day on Pro).
Reports are fast and the database is only busy during a refresh.

**DirectQuery** sends a query to the database every time someone opens or
clicks a visual. On Vercel with Neon, that keeps the database awake, so
you pay for compute all day, and the first click after a quiet spell waits
while it wakes. It's only worth it on a database that's always on, like
Azure Database for PostgreSQL, with a small model, when people need
up-to-the-minute numbers.

## 4. Your kind of install

### Vercel with Neon

- **Use the direct host.** Settings › Reporting shows Neon's direct
  (unpooled) host, without `-pooler` in the name. Neon's pooler runs in
  transaction mode, which doesn't suit BI tools. If you copy a host from
  the Neon console yourself, untick *Connection pooling* first.
- **No certificate to install.** Neon's certificates are trusted by
  Windows. Leave encryption on.
- **The first refresh after a quiet spell is slower.** Neon suspends an
  idle database and wakes it on the next connection, which takes a few
  seconds.
- **Scheduled refresh needs no gateway.** Publish the report, then in the
  Power BI service open the semantic model's settings, enter the
  reporting login and password under *Data source credentials*, and set a
  schedule. The service connects to Neon over the internet.
- **IP allow lists.** If your Neon project only allows certain IP
  addresses, the Power BI service can't connect, because its addresses
  aren't fixed. Leave the allow list off, or wait for the web feed (v1.5).

### Vercel with Supabase

If you brought your own Supabase database:

- **Use the Session pooler host, port 5432** (Supabase dashboard, *Connect*).
  Supabase's direct host is IPv6-only unless you buy the IPv4 add-on, and
  the Power BI service connects over IPv4. The shared pooler works over
  IPv4 on every plan.
- **Not the transaction pooler (port 6543).** It doesn't support the
  prepared statements Power BI's driver uses.
- If Desktop rejects Supabase's certificate, download the CA certificate
  from the Supabase dashboard (Database settings, SSL) and add it to
  *Trusted Root Certification Authorities* on that computer (and on the
  gateway, if you use one).

### Docker

Keep the database port (5432) off the internet. Two safe options:

- **An on-premises data gateway** on a computer that can reach the
  database (the Docker host itself, or another machine on the same
  network). Power BI's gateway has included the PostgreSQL driver since
  June 2025. Add the database as a PostgreSQL connection in the gateway,
  with the reporting login.
- **The web feed**, coming with the v1.5 API, which needs no gateway.

To try it on a laptop, publish port 5432 in `docker-compose.yml` and
connect Desktop to `localhost:5432`. The local database has no SSL, so
Desktop warns that it can't encrypt the connection; click **OK** to connect
without encryption. That's fine for a demo on your own computer, never for
a database other people can reach.

### Azure Container Apps with Azure Database for PostgreSQL

The Azure deployment template arrives with v1.5. It will have a
`reportingAccess` setting with three choices:

| `reportingAccess` | What the template does | Power BI side | Licence |
| --- | --- | --- | --- |
| `none` (default) | Nothing | Use the web feed | Pro |
| `public` | Keeps the database's public endpoint and adds firewall rules for the IP ranges you list (paste the `PowerBI` service tag ranges for your region from Microsoft's published service tags file) | Scheduled refresh, no gateway | Pro |
| `private` | Database on private access only (virtual network), no public endpoint | A virtual network data gateway in the same network, or an on-premises data gateway on a small VM in it | Virtual network gateway: a Power BI Premium (P), Fabric (F) or Embedded A4 or higher capacity. VM gateway: Pro |

Two things to know:

- The database firewall takes IP ranges, not service tags, and Microsoft
  updates the Power BI ranges from time to time, so check them now and then.
- Azure's "Allow public access from any Azure service" switch looks
  convenient, but it lets in connections from any Azure address, including
  other customers' subscriptions. Prefer the IP ranges, or `private`.

Azure Database for PostgreSQL certificates are trusted by Windows, so
there's no certificate to install.

## 5. The starter model

The repository has a Power BI project in
[`integrations/powerbi/unseat-starter/`](../integrations/powerbi/README.md),
and each release has it as a Power BI template (`Unseat.pbit`).

- **The template:** double-click `Unseat.pbit`. Power BI asks for
  **Server** and **Database**: paste them from Settings › Reporting. Then
  sign in with *Database* credentials as the reporting login.
- **The project:** open `Unseat.pbip` in Power BI Desktop, then **Transform
  data › Edit parameters** to set Server and Database, and **Refresh**.

It loads the `reporting` views, joins them in a star schema with a date
table in your time zone, and has measures for the Reports page numbers:
tickets created, resolved and open; median and p90 first response and
resolution hours; resolved by AI and its rate; reopen rate; SLA breaches
and both SLA compliance rates; and AI cost. Its pages are Overview, SLA,
Agents and departments, AI and KB, and Custom fields. Each page has a date
slicer: pick the same dates as on `/reports` and the numbers match.

New custom fields: refresh in Desktop and the new `cf_` columns appear in
`ticket_custom`, because the model never picks columns there. Publish again
to get them into the Power BI service.

## 6. Many installs (MSPs)

One model per client is simplest: save a copy of the starter per client,
each with its own Server and Database.

To see every client in one model, append them: a small table of clients
with their Server and Database, a query function per view, and
`reporting.install.install_id` as the client key on every row. Ids are
random UUIDs, so they never collide between installs, but ticket numbers
do, so show the client next to `number`. The
[model guide](power-bi-model-guide.md#9-many-installs-msps) walks through
it.

Each client's database gets its own reporting login, named after the
database (`unseat_reporting_<database>`). Postgres logins belong to the
whole database server, not to one database, so if several clients'
databases share a server, a single shared login could read all of them.
With one login per database, a client's credentials only open that
client's data. Create access in each install's Settings › Reporting and
enter each client's credentials separately in Power BI.

## 7. Troubleshooting

**"The remote certificate is invalid" or another certificate error.** The
database's certificate isn't trusted by Windows on that computer. Neon and
Azure use publicly trusted certificates, so check the host name first (a
typo or an old host shows this too). For other databases, install the
server's CA certificate into *Trusted Root Certification Authorities* on
the computer running Desktop, and on the gateway machine if you use one.

**Neon: "Endpoint ID is not specified".** Neon works out which database
you mean from the host name (TLS SNI), which Power BI's driver sends, so
this is rare. If it happens, put `endpoint=<endpoint-id>;` in front of the
password, for example `endpoint=ep-cool-name-123456;your-password`. The
endpoint id is the first part of the host name. Neon plans to retire this
workaround, so treat it as temporary.

**Supabase: the service can't connect but Desktop can.** You're on the
direct host, which is IPv6. Switch to the Session pooler host (section 4).

**"Password authentication failed".** The password was rotated, or the
login was removed and created again. Enter the new password: in Desktop,
File › Options and settings › Data source settings, pick the server, *Edit
Permissions › Credentials*; in the service, the semantic model's settings,
*Data source credentials*.

**"Permission denied for schema reporting_pii".** Personal data isn't
shared. Leave those views out, or ask an admin to click **Share personal
data** in Settings › Reporting.

**Timeouts.** The reporting login stops any single query after two
minutes. Use Import instead of DirectQuery, and filter big tables (such as
`reporting_pii.messages`) by date in Power Query.

**A new custom field doesn't show up.** Refresh in Desktop and publish
again. If you added a *Choose columns* step to `ticket_custom`, remove it.

**My numbers don't match `/reports`.** See [Check your
numbers](power-bi-model-guide.md#7-check-your-numbers): usually the time
zone, the date range or a filter on the Reports page.
