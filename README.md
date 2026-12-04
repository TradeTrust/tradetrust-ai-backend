# tradetrust-ai-backend

API for the TradeTrust AI Template Generator. It checks a Google sign-in, accepts one PDF or image, and returns a document template. Quota, upload checks, and the daily spend ceiling are enforced before the model is called.

`POST /template-generator/generate` sends the upload to OpenRouter when `AI_ENABLED=true` and both `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` are set. The model is `z-ai/glm-5.3-flash`. A PDF is rendered to page images. A PNG or JPG is sent as itself. Each request sets zero data retention. This model cannot turn reasoning off, so the request uses the lowest effort.

The model reply is JSON. `credentialSubject` is one object: each property name is a `data-field`, and each value is `{ key, value }`. `key` is the printed label and `value` is the text copied from the document. A list, or a value nested beyond that pair, is rejected. A name and an address in the same column are separate fields. A QR code printed on the page is read and placed back into the template.

Postgres runs in Docker for local development. The hosted API is one Lambda behind a Function URL. The browser can choose a file up to 10 MB. A file over 4 MB is reduced in the browser, and the function rejects anything still over 4 MB.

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

| Variable                  | Purpose                                             |
| ------------------------- | --------------------------------------------------- |
| `DATABASE_URL`            | Postgres connection string                          |
| `PORT`                    | HTTP port, `8080` locally                           |
| `GOOGLE_CLIENT_ID`        | One Google OAuth web client ID                      |
| `ALLOW_TEST_TOKENS`       | Dev and CI only. Ignored when `NODE_ENV=production` |
| `AI_ENABLED`              | Send uploads to OpenRouter when `true`              |
| `OPENROUTER_MODEL`        | Model id, `z-ai/glm-5.3-flash`                      |
| `OPENROUTER_API_KEY`      | OpenRouter key                                      |
| `DAILY_ATTEMPTS`          | Attempts per user per day. Default `3`              |
| `DAILY_SPEND_CEILING_USD` | Daily spend ceiling. Default `10`                   |
| `ESTIMATED_MAX_COST_USD`  | Amount reserved for each hold. Default `0.20`       |
| `CORS_ORIGINS`            | Browser origins allowed to call the API             |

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

`src/lambda.ts` exports `handler` and `anonymise`. `handler` is the Function URL for `GET /health`, `GET /template-generator/quota`, and `POST /template-generator/generate`. The function timeout is 90 seconds. `anonymise` runs at 00:30 SGT and does not call the model.

`npm run package:lambda` compiles the server and installs production dependencies into `.lambda`. Build that package on Linux. `@napi-rs/canvas` needs the Linux x64 binary, so a package built on macOS will not run in Lambda. `.github/workflows/deploy.yml` builds it on Ubuntu and deploys the dev stack with SAM. A push to `dev` deploys `tradetrust-ai-backend-dev` with 50 attempts per user per day. Its browser origins are `https://dev.tradetrust.io` and `https://deploy-preview-1160--tradetrust-dev.netlify.app`. A push to `main` runs `.github/workflows/deploy-prod.yml` and deploys `tradetrust-ai-backend-prod` with 3 attempts per user per day and `https://ref.tradetrust.io` as the only browser origin. A manual run deploys only when that workflow is started from its own branch. The database must be reachable from the function. Each warm container keeps one Postgres connection and closes it after 10 seconds idle. The API function is capped at 40 concurrent executions and the nightly job at 1, so a spike stays under the connection limit of a `db.t4g.micro`. Set `idle_in_transaction_session_timeout` to `10000` on the RDS parameter group as well. The function also sets that limit on each connection.

```bash
npm run package:lambda
cd infra
sam build
sam deploy --guided
```

Run `npm run migrate` against RDS before the functions run. `npm run dev` remains the local server and uses the same 4 MB cap.
