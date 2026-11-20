# trustvc-ai-functions

Usage service for the AI Template Generator. It verifies Google sign-in, checks uploads, counts attempts, and enforces the daily spend ceiling. `POST /template-generator/generate` sends the upload to OpenRouter when `AI_ENABLED=true` and `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` are set. The model is `z-ai/glm-5.3-flash`. It reads images, so a PDF is sent as rendered page images and a PNG or JPG is sent as itself. Every request sets zero data retention. Reasoning cannot be turned off for this model, so it is set to the lowest effort. The model reply is JSON. `credentialSubject` is one object: each property name is a `data-field`, and each value is `{ key, value }`. A list, or a value nested beyond that pair, is rejected. The response `credentialSubject` is an object. Each property name is a `data-field` from the HTML template, and each value is `{ key, value }`: `key` is the printed label and `value` is the text copied from the document. A name and an address in the same column are separate pairs.

Postgres runs in Docker. Quota and the daily anonymisation job are Lambda handlers. Generate is an HTTP server because a 10 MB file does not fit in a Lambda event.

## Run locally

```bash
cp .env.example .env
npm install
npm run db:up
npm run migrate
npm run dev
```

The database is `template_generator` on `localhost:54329`. `npm run dev` and `npm run migrate` read `.env`.

`GET /health`

`GET /template-generator/quota` with `Authorization: Bearer <Google ID token>`

`POST /template-generator/generate` with the same bearer token and multipart `file` plus `consent=true`.

## What is stored

`users` keeps `google_sub` only. Email is read from the token to apply role rules and is not stored. `generations` has one row per AI call. `role_rules` is the only table that may contain an email, and only for a hand-edited tester rule. A day is 00:00–24:00 Asia/Singapore.

The anonymisation handler clears `google_sub` 90 days after `last_seen_at` and keeps the generation rows. The next sign-in creates a new `user_id`.

## Attempts and spend

A call is counted when its status is `held`, `success`, or `failed`. `released` means the AI was never called and is not counted. A hold older than 90 seconds is marked `failed` and keeps its reserved cost. The default limit is 3 attempts. The spend ceiling is $10, and each hold reserves $0.20 until the real cost is known.

These rules are covered with a stand-in model client in tests. The running server has no model client.

## Lambda

`src/lambda.ts` exports `quota` and `anonymise`. `infra/template.yaml` schedules anonymisation at 00:30 SGT. Build with `npm run build` before deploying. Run `npm run migrate` against RDS before the functions run.

Generate stays on `npm start` (or the container image) so the process can read a 10 MB body directly.
# tradetrust-ai-backend
# tradetrust-ai-backend
