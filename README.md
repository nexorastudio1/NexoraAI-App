# Nexora AI

A responsive AI workspace with accounts, streaming chat, image and document analysis, browser voice, plugins, and profile settings. The backend supports Gemini, Groq, OpenRouter, and optional legacy providers.

## Free text and image generation

Gemini is the primary text provider, with Groq and free-only OpenRouter as automatic fallbacks. Cloudflare Workers AI supplies image generation using `@cf/black-forest-labs/flux-1-schnell`. Cloudflare Free includes a daily allocation of Neurons shared across models. Check [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) for current limits and paid-plan overages.

1. Create a Cloudflare account on the Free plan and follow the [Workers AI REST setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) to obtain an account ID and API token.
2. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `backend/.env` using your own values. Keep them out of the frontend environment.
3. Restart the backend. Use Image Studio or the image button in the chat composer to generate an image. The composer also accepts `/image` followed by a description.

From `backend/`, run `npm run check:gemini` to verify model access and streaming. Add `-- --full` to test follow-up turns, a long response, an image and a synthetic PDF upload. Add `-- --probe` for a minimal non-streaming check. These checks consume Gemini quota.

From `backend/`, run `npm run check:ai` for three live text turns. Run `npm run check:ai -- --image` to also generate and save `cloudflare-smoke.jpg`. These checks consume the Cloudflare account's allowance. The image check will not overwrite an existing file.

`AI_PROVIDER_ORDER=gemini,groq,openrouter` uses Gemini first, then Groq and OpenRouter. Each needs its own key and has independent limits. OpenRouter accepts `openrouter/free` or a catalog-listed `:free` model with zero pricing. It checks the catalog before inference and limits provider prices to zero. Cloudflare images are the default. Legacy text and image providers remain available through explicit provider configuration and may incur charges.

## Project structure

- `backend/` — Express API for authenticated chat, temporary uploads, and isolated Python execution.
- `frontend/` — React, TypeScript, Vite, and Tailwind application.
- `supabase/schema.sql` — private profile, workspace, and profile-photo storage policies.
- `supabase/migrations/` — account roles, RLS-protected audit/search tables, admin functions, private generated-image storage, and Temporary Chat usage counts.
- `supabase/bootstrap_admin.sql.example` — manual first-admin assignment for the SQL Editor.
- `frontend/src/auth/` — Supabase email/password, Google OAuth, verification, and recovery flows.
- `frontend/src/workspace/` — account-scoped conversation, memory, settings, and plugin persistence.

## Supabase setup

1. Create a Supabase project. For a new project run `supabase/schema.sql`, then each SQL file in `supabase/migrations/` in timestamp order. On an existing Nexora project, apply each migration that has not already been applied, in order, including `20261206_temporary_chat_metrics.sql` for Temporary Chat counts.
2. In **Authentication → Providers**, enable Email and turn on **Confirm email**. The app blocks unverified sessions and the backend checks verification on every protected API request.
   In **Authentication → Email Templates → Confirm signup**, include `{{ .Token }}` in the email body so Supabase sends the six-digit code the app asks users to enter. The code's expiry and email rate limits are controlled in Supabase Auth settings.
3. Enable Google in **Authentication → Providers → Google**. Create a Google OAuth web client in Google Cloud, then add its Client ID and Client Secret in Supabase. Set the Google redirect URI to the callback shown by Supabase.
4. In **Authentication → URL Configuration**, set the Site URL to `http://localhost:5173` and allow `http://localhost:5173` as a redirect URL. Add the production frontend URL before deployment.
5. For email delivery to arbitrary addresses, configure a trusted SMTP sender in Supabase **Authentication → SMTP Settings**. Supabase's built-in email service is limited to project team addresses and low test volume.
6. Copy `frontend/.env.example` to `frontend/.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the Supabase project API settings. Copy `backend/.env.example` to `backend/.env` and set the same `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` values there. Never use a Supabase service-role key in the frontend or this API.

Google OAuth requires a Google Cloud **OAuth Client ID and Client Secret**; enter them in Supabase's Google provider settings. Email verification/reset delivery requires Supabase's Auth email service; configure SMTP host, port, username, password, sender address, and sender name there for production delivery. No OAuth or SMTP secrets belong in the frontend environment.

The browser uses Supabase's public publishable key with row-level security. The backend verifies each session with Supabase Auth before chat, uploads, or code execution. The backend must have `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (or legacy `SUPABASE_ANON_KEY`) set. If setup is incomplete, Nexora shows a configuration screen and protected backend endpoints fail closed.

### Local preview without a Supabase project

For a UI preview only, set `VITE_DEMO_MODE=true` in `frontend/.env.local` and run the frontend. The demo uses a local preview user and stores workspace data in that browser. It does not provide accounts, cross-device sync, live AI replies, image generation, uploads, or admin access. Remove the flag or set it to `false` after configuring real Supabase URL and publishable-key values to use the connected features.

## Admin dashboard and audit data

After the migrations are applied, create and verify the account that should be the first administrator. Replace the email in `supabase/bootstrap_admin.sql.example` and run it manually in the Supabase SQL Editor as the project owner. The application has no role-assignment endpoint; authenticated users cannot insert or update `user_roles`, and profile updates cannot change roles.

The `/admin` page first calls `GET /api/admin/me`. The backend validates the Supabase access token and checks `user_roles` through the caller's JWT before any admin data route runs. Every admin route repeats that check, and the database RPCs independently verify the admin role. Account and audit queries run with the administrator's JWT under RLS; no service-role key is needed or accepted by the frontend. Admins can view account verification and status totals, logins, conversations, messages, generated images, Temporary Chat request counts, and recent registrations; search by username/email/display name; inspect account creation and last-login dates, search/activity records; and suspend or restore non-admin accounts. Admins cannot suspend themselves or another admin from the dashboard.

Total login and generated-image figures count audit events recorded after their corresponding audit migrations are applied; Supabase only retains the latest sign-in timestamp, so earlier login totals cannot be reconstructed.

Search history records are created after a grounded web search succeeds, not for ordinary chat messages. Users can view and delete only their own records. Activity entries include account creation, login/logout, profile changes, regular chat requests, Temporary Chat request counts, web searches, uploads, and administrator account-status changes; they do not contain chat message text or uploaded file contents. Temporary Chat requests are counted for admin usage metrics, but their prompts and search queries are not added to Nexora history. The database reads login timestamps from Supabase Auth's `last_sign_in_at` field and records login activity from its auth-user update trigger.

Apply the migrations before using `/admin`. Without them, the backend returns an explicit setup error and does not load admin data. RLS controls profiles, search history, activity, user roles, active workspaces, and generated images. The admin UI is not an authorization boundary; the backend and SQL policies are.

## Run locally

Requirements include Node.js 22 or newer, a Supabase project, and at least one AI provider key. The Google Gen AI SDK requires Node.js 22. The provider setup above covers text and images.

1. Install backend dependencies in `backend/` and copy `.env.example` to `.env`.
2. Add Supabase URL/public key and one or more AI provider keys to `backend/.env`.
3. Install frontend dependencies in `frontend/`, copy `.env.example` to `.env`, and add the Supabase URL/public key.
4. In separate terminals run `npm run dev` from `backend/` and `npm run dev` from `frontend/`.
5. Open `http://localhost:5173`.

The browser uses `VITE_API_URL=http://localhost:3001` by default. Set it to the deployed API URL when hosting separately. Set backend `ALLOWED_ORIGIN` to the frontend origin.

## Features

- **Accounts:** email/password registration and sign-in, Google OAuth, six-digit email verification with resend cooldown, password reset, session persistence, account switching, and logout.
- **Private data:** each user's conversations, messages, memories, settings, plugin switches, and profile names are saved in their own Supabase Postgres workspace row protected by row-level security. Conversation and message IDs, roles, content, timestamps, attachments, and image references are retained in that private workspace. Private profile photos use the `profile-photos` bucket and per-user Storage policies. Existing browser-local chats are not uploaded automatically; the Settings page offers a deliberate import into the signed-in account.
- **Chat** streams responses and falls back from Gemini to Groq, then to free-only OpenRouter. Conversation context is retained across providers. Once text has been displayed, an interrupted stream is not replayed on another provider.
- **Temporary Chat:** start an in-memory conversation from the sidebar. It is never included in workspace autosave and is discarded when exited, replaced, or the app closes. Successful requests increment a count-only activity event; prompts and search queries are not retained by Nexora. The selected AI provider still receives prompts to generate replies and applies its own retention policy.
- **Image generation** uses Cloudflare FLUX by default. Generate in Image Studio or directly in chat with `/image description`. Saved images appear in the account library. Temporary chat images remain in memory. Legacy image providers require explicit selection and may incur charges.
- **Live information** uses Tavily when configured and includes source links. Without Tavily, Gemini Google Search grounding can be used when available. If search fails, fallback answers are clearly marked as unverified. Google grounding may incur separate charges.
- **AI models** default to `gemini-3.8-flash`, `qwen/qwen3.8-27b`, and `openrouter/free`. The Google Gen AI SDK uses the Interactions API for streaming. Provider access depends on the configured account and current availability.
- **Uploads:** attach or drag up to five images, PDFs, or text/source files into chat. Each file can be up to 25 MB, with a 50 MB combined limit per message. Uploads have progress feedback and temporary backend storage; old chat messages keep metadata but not image bytes.
- **Code:** generated code blocks have syntax highlighting, copy, and download actions. Python blocks can run through the Docker sandbox; HTML/CSS/JavaScript have a sandboxed browser preview.
- **Plugins:** enable/disable Image understanding, Document analysis, and Saved memory. The registry remains expandable for future integrations.
- **Voice:** microphone input and speech playback use browser Web Speech APIs. Voice choices come from the actual browser/device voice list, can be previewed, and are saved per user.
- **Appearance/profile:** Dark, soft Light, and System themes; font size, accent color, personalization, verified email, profile photo, display name, account switching, and optional convenience passcode.

## Environment variables

Frontend (`frontend/.env`):

- `VITE_API_URL` — backend URL.
- `VITE_SUPABASE_URL` — Supabase project URL.
- `VITE_SUPABASE_PUBLISHABLE_KEY` — Supabase public publishable key (safe for browser use with RLS).
- `VITE_AUTH_REDIRECT_URL` — optional sign-in/verification/reset return URL; also allow it in Supabase Auth URL Configuration.

Backend (`backend/.env`):

- `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` — validate bearer sessions; the legacy `SUPABASE_ANON_KEY` can be used instead.
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` — Cloudflare Workers AI account and token.
- `CLOUDFLARE_MODEL`, `CLOUDFLARE_IMAGE_MODEL` — optional Cloudflare model overrides.
- `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` — independent text-provider keys.
- `GEMINI_IMAGE_MODEL` — Gemini image model ID (defaults to `gemini-3.1-flash-image`); image generation reuses `GEMINI_API_KEY`.
- `OPENAI_IMAGE_MODEL` — OpenAI image model ID (defaults to `gpt-image-2.5-sunburst`); image generation reuses `OPENAI_API_KEY`.
- `IMAGE_GENERATION_PER_MIN` — per-process image generation request limit (defaults to 5 per minute per client IP).
- `AI_PROVIDER_ORDER` — initial fallback order for regular chat.
- `AI_IMAGE_PROVIDER_ORDER` — image providers in order, defaulting to `cloudflare`.
- `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL` — text model IDs. OpenRouter defaults to `openrouter/free`.
- `ALLOWED_ORIGIN`, `PORT`, request-rate limits, upload limits, and Python sandbox options — see `.env.example`.

## API and limits

Chat requests may set `temporary: true`; successful temporary requests create a count-only activity event and skip persistent search-history writes.

- `GET /api/health` — public backend status and upload limits; it never returns API keys.
- `POST /api/uploads` and `DELETE /api/uploads/:uploadId` — require a verified account session; uploaded files are owned by that account.
- `POST /api/chat` and `POST /api/chat/stream` — account-session chat endpoints. Current-information queries use Tavily when configured or Gemini Google Search grounding.
- `POST /api/images/generate` — requires a verified account session and a configured image provider; returns generated image bytes as base64.
- `POST /api/code/execute` — requires a verified account session; Python runs in an isolated Docker container.
- `GET /api/search-history` and `DELETE /api/search-history/:id` — return or delete only the signed-in user's search records.
- `/api/admin/*` — every route requires a verified Supabase session and an explicit `user_roles.role = 'admin'` row; includes account search/stats, per-account history/activity, and suspend/restore.
- Chat requests default to 20 per minute, uploads to 30 per minute, and code runs to 10 per minute. Binary files are limited to 25 MB each and 50 MB per chat message. Text attachments are limited to 240 KB.
- Image generation defaults to 5 requests per minute per client IP. Saved image history requires applying `supabase/migrations/20261204_generated_image_library.sql`; the `generated-images` bucket is private and limited to 25 MB per file.
- Temporary uploaded bytes stay in backend memory for 30 minutes or until a backend restart. They are sent to the selected AI provider for analysis and are not saved to chat history.

## Security and storage

- Provider secrets and Google OAuth/SMTP credentials stay in backend or Supabase provider settings. Do not commit `.env` files or put provider secrets in frontend code.
- Supabase verifies account passwords and manages confirmation/reset tokens; Nexora does not store plaintext passwords or custom verification codes.
- Postgres row-level security restricts profile and workspace rows to `auth.uid()`. Private Storage policies restrict profile photos to the user's own folder. The API validates Supabase access tokens and email confirmation before serving protected endpoints.
- Profile photos accept JPEG, PNG, or WebP up to 5 MB. The Storage bucket is private and the UI uses short-lived signed URLs.
- Set `TRUST_PROXY=1` only behind a trusted reverse proxy. Ensure the proxy permits at least 25 MB requests for `/api/uploads`.

## Tests and provider setup limits

Run `npm test` in `backend/` and `npm run build` in `frontend/`. These exercise backend request/streaming paths, auth enforcement, file ownership, search grounding/citations, and compile the responsive UI. Real Google OAuth, email delivery, avatar storage, and live AI-provider billing/quota require the Supabase/Google/SMTP/provider credentials and settings above; those must be verified against the configured project.

### Chat reliability

Chat requests use a maximum 120-second timeout per attempt. `AI_PROVIDER_MAX_ATTEMPTS` includes the initial attempt and is capped at four, allowing up to three retries. Temporary 408, 429, 500, 502, 503 and 504 responses use exponential backoff and respect short provider retry delays. Daily or billing quota exhaustion and rejected access skip retries. The overall `AI_TOTAL_TIMEOUT_MS` budget can shorten retries to leave time for fallback.

Groq and OpenRouter fallback require their respective keys. History is passed to each provider. Once text has been streamed to the browser, the backend does not restart the answer on another provider, which avoids duplicate text.

## Provider setup and live checks

Create separate accounts and add only the providers you intend to use to `backend/.env`. See `backend/.env.example` for the variable names.

- [Google AI Studio](https://aistudio.google.com/apikey) supplies `GEMINI_API_KEY`. The default model is `gemini-3.8-flash`.
- [GroqCloud](https://console.groq.com/keys) supplies `GROQ_API_KEY`. Set `GROQ_MODEL` to a model available to your account.
- [OpenRouter](https://openrouter.ai/keys) supplies `OPENROUTER_API_KEY`. Keep `OPENROUTER_MODEL=openrouter/free` or select a verified zero-price `:free` variant.
- [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) supplies `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
- [Tavily](https://app.tavily.com/) supplies the optional `TAVILY_API_KEY` for live search.

Restart the backend after changing environment values. From `backend/`, run `npm run check:providers` to make a small live request to each configured provider and test image generation. This consumes provider quota and can incur charges on paid plans. Unconfigured providers are reported as such. The script prints status and model names only. Model catalog presence alone does not guarantee inference access.

Provider monitoring in the admin dashboard shows request counts, failures, rate limits, response times, last success and currently active providers. Counters reset when the backend restarts.

Use `npm run check:providers -- --metadata-only` to check listed text models without generating responses. A listed model can still fail during inference.

## Voice and public pages

For cloud voice, configure `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` in the backend. Azure Speech provides Albanian (Albania) neural voices, including Anila and Ilir. The app also uses a matching English neural voice when Azure is selected. Browser voice playback remains available. Voice service usage may be billed by Microsoft.

The Vite frontend deploys with output directory `dist`. Host the Express backend separately and set Vercel `VITE_API_URL` to its HTTPS origin. Set `PUBLIC_SITE_URL` to your HTTPS site origin to generate a domain-specific sitemap and crawler policy at build time. The privacy and terms pages in this repository are drafts that require operator review before public release.
