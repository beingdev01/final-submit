# Final Submit

Submit once and know it reached the server, even when the network drops. Let a cyber café print your form without ever receiving your Aadhaar or bank number.

Built for SNH'26, Web Development track, problem **SNH-WD-01 StateSync Web**. Work started in the build phase; the first commit is dated 3 Dec 2026.

> **Status: M0 skeleton.** Express serves the React build with a health check. The live URL (planned: https://final-submit.codescriet.dev) is not deployed yet. All demo data is fictional.

## Run locally

Needs Node 24.21 (`nvm use`) and Docker.

```bash
npm ci
docker run -d --name final-submit-pg --restart unless-stopped \
  -p 127.0.0.1:5433:5432 -v final-submit-pgdata:/var/lib/postgresql/data \
  -e POSTGRES_PASSWORD=<superuser-password> postgres:17-alpine
# create role + database final_submit, then:
cp .env.example .env   # fill in DATABASE_URL and SESSION_SECRET, chmod 600 .env
npm run db:deploy      # apply migrations
npm run build && npm start
curl localhost:5090/healthz
```

Development: `npm run dev`, then open http://localhost:5173.
