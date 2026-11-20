# tradetrust-ai-backend

API for the TradeTrust AI Template Generator. It checks a Google sign-in, accepts one PDF or image, and returns a document template. Quota, upload checks, and the daily spend ceiling are enforced before the model is called.

`POST /template-generator/generate` sends the upload to OpenRouter when `AI_ENABLED=true` and both `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` are set. The model is `z-ai/glm-5.3-flash`. A PDF is rendered to page images. A PNG or JPG is sent as itself. Each request sets zero data retention. This model cannot turn reasoning off, so the request uses the lowest effort.

The model reply is JSON. `credentialSubject` is one object: each property name is a `data-field`, and each value is `{ key, value }`. `key` is the printed label and `value` is the text copied from the document. A list, or a value nested beyond that pair, is rejected. A name and an address in the same column are separate fields. A QR code printed on the page is read and placed back into the template.

Postgres runs in Docker. Quota and the daily anonymisation job are Lambda handlers. Generate stays on this HTTP server because a 10 MB file does not fit in a Lambda event.

## Prerequisites

- Node.js 20 or newer
- Docker, for the local Postgres database

## Local development

```bash
cp .env.example .env
npm install
npm run db:up
npm run migrate
npm run dev
```

The database is `template_generator` on `localhost:54329`. `npm run dev` and `npm run migrate` read `.env`. The server listens on port `8080`.

Copy the values in `.env.example`. Leave `OPENROUTER_API_KEY` empty in that file and put the real key only in `.env`.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string |
| `PORT` | HTTP port, `8080` locally |
| `GOOGLE_CLIENT_IDS` | Comma-separated Google OAuth web client IDs |
| `ALLOW_TEST_TOKENS` | Dev and CI only. Ignored when `NODE_ENV=production` |
| `AI_ENABLED` | Send uploads to OpenRouter when `true` |
| `OPENROUTER_MODEL` | Model id, `z-ai/glm-5.3-flash` |
| `OPENROUTER_API_KEY` | OpenRouter key |
| `DAILY_ATTEMPTS` | Attempts per user per day. Default `3` |
| `DAILY_SPEND_CEILING_USD` | Daily spend ceiling. Default `10` |
| `ESTIMATED_MAX_COST_USD` | Amount reserved for each hold. Default `0.20` |
| `CORS_ORIGINS` | Browser origins allowed to call the API |

## API

`GET /health`

`GET /template-generator/quota`

`Authorization: Bearer <Google ID token>`

`POST /template-generator/generate`

Same bearer token. Multipart body with `file` and `consent=true`. Accepted files are PDF, PNG, and JPG.

The user message sent to the model is the page images only. Text in the image is treated as document content. A photo, screenshot, or page that is not a printed business document is rejected.

## What is stored

`users` keeps `google_sub` only. Email is read from the token to apply role rules and is not stored. `generations` has one row per AI call. `role_rules` is the only table that may contain an email, and only for a hand-edited tester rule. A day is 00:00–24:00 Asia/Singapore.

The anonymisation handler clears `google_sub` 90 days after `last_seen_at` and keeps the generation rows. The next sign-in creates a new `user_id`.

## Attempts and spend

A call is counted when its status is `held`, `success`, or `failed`. `released` means the model was never called and is not counted. A hold older than 90 seconds is marked `failed` and keeps its reserved cost. The default limit is 3 attempts. The spend ceiling is $10, and each hold reserves $0.20 until the real cost is known.

Tests cover these rules with a stand-in model client. The running server calls OpenRouter when AI is enabled.

```bash
npm test
```

## Lambda

`src/lambda.ts` exports `quota` and `anonymise`. `infra/template.yaml` schedules anonymisation at 00:30 SGT. Those functions do not call the model.

```bash
npm run build
```

Run `npm run migrate` against RDS before the functions run.

Generate stays on `npm start`, or the container image, so the process can read a 10 MB body directly.
