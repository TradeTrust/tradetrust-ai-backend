# tradetrust-ai-backend

API for the TradeTrust AI Template Generator. It checks a Google sign-in, accepts one PDF or image, and returns a document template. Quota, upload checks, and the daily spend ceiling are enforced before the model is called.

`POST /template-generator/generate` sends the upload to OpenRouter when `AI_ENABLED=true` and both `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` are set. The model is `tencent/hy4-flash` with `OPENROUTER_REASONING=off`. A PDF is rendered to page images. A PNG or JPG is sent as itself. Each request sets zero data retention. This model ignores the lowest reasoning effort and runs out of output tokens, so reasoning is turned off. For a model that cannot turn reasoning off, set `OPENROUTER_REASONING=minimal`.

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

| Variable                                                                 | Purpose                                                                                                                           |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                           | Postgres connection string                                                                                                        |
| `PORT`                                                                   | HTTP port, `8080` locally                                                                                                         |
| `GOOGLE_CLIENT_ID`                                                       | One Google OAuth web client ID                                                                                                    |
| `ALLOW_TEST_TOKENS`                                                      | Dev and CI only. Ignored when `NODE_ENV=production`                                                                               |
| `AI_ENABLED`                                                             | Send uploads to OpenRouter when `true`                                                                                            |
| `OPENROUTER_MODEL`                                                       | Model id, `tencent/hy4-flash`                                                                                                     |
| `OPENROUTER_REASONING`                                                   | `off` for `tencent/hy4-flash`. Default `minimal`                                                                                  |
| `OPENROUTER_API_KEY`                                                     | OpenRouter key                                                                                                                    |
| `DATABASE_SECRET_ARN`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME` | Hosted stacks. Used instead of `DATABASE_URL`: credentials come from a Secrets Manager secret with JSON `username` and `password` |
| `DAILY_ATTEMPTS`                                                         | Attempts per user per day. Default `3`                                                                                            |
| `DAILY_SPEND_CEILING_USD`                                                | Daily spend ceiling. Default `10`                                                                                                 |
| `ESTIMATED_MAX_COST_USD`                                                 | Amount reserved for each hold. Default `0.20`                                                                                     |
| `CORS_ORIGINS`                                                           | Browser origins allowed to call the API                                                                                           |

## API

`GET /health`

`GET /template-generator/quota`

`Authorization: Bearer <Google ID token>`

A Google ID token is accepted once. The response carries a replacement bearer in the `x-session-token` header, valid until the Google token would have expired. Send that value as the bearer on every later call; presenting the same Google token again returns `AUTH_REQUIRED`.

`POST /template-generator/generate`

`Authorization: Bearer <x-session-token value>`. Multipart body with `file` and `consent=true`. Accepted files are PDF, PNG, and JPG.

If a call returns `AUTH_REQUIRED`, for example because the response that carried `x-session-token` never arrived, get a fresh Google ID token and send it as the bearer. The service cannot reissue a session for a Google token it has already accepted.

The user message sent to the model is the page images only. Text in the image is treated as document content. A photo, screenshot, or page that is not a printed business document is rejected.

## What is stored

The API stores the Google account id needed to apply the daily limit. The email address used to sign in and the contents of an upload are not stored automatically. The exception is a role rule that an operator enters by hand: a rule that matches on email keeps that email in `role_rules.match_value`. Unused account ids are cleared after 90 days, except accounts that have matched a developer rule; those are marked retained and are not cleared automatically. Each generation records its outcome and cost so the limit can be enforced.

## Attempts and spend

Each person has a limited number of attempts per Singapore day. A call that never reaches the model is not counted. A shared daily spend ceiling stops further calls once it is reached. Requests that match a developer rule skip both the per-person attempt limit and the spend ceiling check, so the ceiling is not a hard limit on total spend for the account. Defaults are in the environment table above. OpenRouter shows usage for the account. Per-person figures stay in the database for the operators of this service.

```bash
npm test
```

## Deploy

The hosted API is a Lambda function. Build the package on Linux. The canvas library needs the Linux binary, so a package built on macOS will not run there. A push to `dev` deploys the development stack. A push to `main` deploys production. `npm run dev` remains the local server.

Both stacks are configured the same way. Each workflow reads the settings below, where `<ENV>` is `DEV` or `PROD`.

| Setting                                                | Kind     | Purpose                                                                                                                                                 |
| ------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<ENV>_DATABASE_SECRET_ARN`                            | Variable | Secret with JSON `username` and `password`, such as the RDS-managed master secret                                                                       |
| `<ENV>_DATABASE_HOST`, `<ENV>_DATABASE_NAME`           | Variable | Required with the secret ARN                                                                                                                            |
| `<ENV>_DATABASE_PORT`                                  | Variable | Optional. Default `5432`                                                                                                                                |
| `<ENV>_VPC_SUBNET_IDS`, `<ENV>_VPC_SECURITY_GROUP_IDS` | Variable | Optional, both or neither. Comma-separated IDs                                                                                                          |
| `<ENV>_GOOGLE_CLIENT_ID`                               | Secret   | The Google OAuth web client ID                                                                                                                          |
| `<ENV>_OPENROUTER_MODEL`, `<ENV>_OPENROUTER_REASONING` | Secret   | Optional. Default `tencent/hy4-flash` with reasoning `off`                                                                                              |
| `<ENV>_OPENROUTER_API_KEY`                             | Secret   | The OpenRouter key. Passed to the Lambda environment                                                                                                    |
| `<ENV>_DATABASE_URL`                                   | Secret   | Fallback only, used while `<ENV>_DATABASE_SECRET_ARN` is not set. The value is then visible in the Lambda configuration and the deploy prints a warning |
| `DEV_AWS_ACCESS_KEY_ID`, `DEV_AWS_SECRET_ACCESS_KEY`   | Secret   | Deploy credentials, shared by both stacks                                                                                                               |

Only the database credentials live in Secrets Manager. With `<ENV>_DATABASE_SECRET_ARN` set, the Lambda environment holds the secret ARN, not the password, and the functions may read only that secret. They read it once per container. When the database rejects the password, as after a rotation of an RDS-managed secret, they read it again and retry once.

After `sam deploy`, each workflow invokes the stack's `MigrateFunction`, which applies any migration in `migrations/` that the database has not recorded. A failed migration fails the deploy. The new code is already live by then, so keep migrations backward compatible with the code before them. In each environment one database user serves both the API and the migrations, so it must be able to create tables.

A stack joins its database's VPC when both VPC variables are set. All three functions then run in those private subnets. The subnets need a route to a NAT gateway so the functions can reach OpenRouter, Google and Secrets Manager, and the database security group must allow TCP 5432 from the Lambda security group. Without the variables, the stack stays outside a VPC.

The AWS user the workflows deploy with needs `cloudformation:DescribeStacks` and `lambda:InvokeFunction` on the migrate function, besides what `sam deploy` needs.

```bash
npm run package:lambda
cd infra
sam build
sam deploy --guided
```
