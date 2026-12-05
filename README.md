# Unseat

**Unseat your helpdesk. $0 per seat.**

Unseat is an open-source, AI-native helpdesk. Email comes in, the AI triages it and either answers from your knowledge base or hands it to a person. Bring your own OpenAI or Anthropic key. MIT licensed.

> Unseat is being built in public, one step at a time. This README grows with it; the full version lands with the launch.

## Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fw00tw00t111%2Funseat&project-name=unseat&repository-name=unseat&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22resend%22%2C%22productSlug%22%3A%22resend-email%22%7D%5D)

The button clones this repo and connects Neon (Postgres), Vercel Blob and Resend. No environment variables to type. When the deploy finishes, open the URL and Unseat walks you through `/setup`.

Vercel Hobby is for personal, non-commercial use: fine for a trial. Company use needs Vercel Pro, and production belongs in your own cloud (an Azure Container Apps template is planned).

### Docker

```bash
docker compose up
```

Then open http://localhost:3000. The app runs migrations on start and sends you to `/setup`.

## Develop

```bash
npm install
cp .env.example .env.local   # point DATABASE_URL at a Postgres
npm run db:migrate
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm test` | Unit tests |
| `npm run test:db` | Tests against a real Postgres (set `TEST_DATABASE_URL`) |
| `npm run db:generate` | Create a SQL migration after changing `lib/db/schema` |
| `npm run db:migrate` | Apply pending migrations |
| `npm run typecheck` | TypeScript check |

## License

[MIT](LICENSE)
