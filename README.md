# API Sentinel

API Sentinel is a web application for registering API projects and endpoints, running scheduled health checks, and reviewing uptime, latency, and anomalies from a dashboard.

**Production frontend:** [api-sentinel-snowy.vercel.app](https://api-sentinel-snowy.vercel.app)

## Problem and objectives

Teams need a quick way to notice when an API stops responding, returns an unexpected status, or becomes slow. API Sentinel centralizes endpoint monitoring and recent check results so that issues are easier to spot.

The project aims to:

- Let each user manage their own API projects and monitored endpoints.
- Run periodic and manual checks and retain their results.
- Summarize endpoint availability, real uptime percentages, latency, and anomalous results.
- Store custom endpoint headers securely with AES-256-GCM encryption at rest.
- Provide a responsive dashboard across desktop and mobile widths.

## Features

- Email and password registration and login with bearer-token authentication (`GET /api/auth/me`).
- Create, edit, pause, and delete projects.
- Add, edit, and delete endpoints using `GET`, `POST`, `PUT`, or `DELETE` with encrypted custom headers (masked in all API responses and UI).
- SSRF-hardened monitoring with DNS pinning, strict redirect allowlisting, IPv6 transition/reserved range blocking, and bounded timeouts.
- Scheduled checks (every 30s) and manual project checks.
- Dashboard summaries with real uptime %, project/status filters, server-side history pagination, anomaly alerts, and visibility-aware polling.
- Request validation, proxy-aware rate limiting (separate auth and API limits), security headers, and graceful shutdown.

## Technology

- **Frontend:** React 19, TypeScript, Vite, CSS.
- **Backend:** Node.js, Express 5, Mongoose, MongoDB.
- **Authentication & security:** JSON Web Tokens, bcryptjs, Zod, AES-256-GCM (`node:crypto`), Helmet.
- **Deployment:** Vercel for the frontend; Render for the backend (`render.yaml`).

## Architecture

```mermaid
flowchart LR
    Browser[React and Vite frontend<br/>Vercel] -->|JSON API<br/>Bearer token| API[Express backend<br/>Render]
    API --> DB[(MongoDB)]
    API -->|DNS-pinned HTTP/HTTPS checks| Target[Monitored APIs]
    API -->|Check results and dashboard data| Browser
```

The browser calls the Express API using `VITE_API_URL`. The API stores users, projects, endpoints (with encrypted headers), and check results (30-day TTL) in MongoDB. Monitoring checks validate and pin resolved public IPs before opening outbound sockets.

## Repository layout

```text
.
├── client/
│   ├── .env.example        # Frontend env template
│   ├── public/             # Static assets
│   └── src/
│       ├── components/     # Modular dashboard, tables, modals, project & alert views
│       └── lib/            # Safe API client, monitoring helpers, and unit tests
├── server/
│   ├── .env.example        # Backend env template
│   └── src/
│       ├── middleware/     # Authentication middleware
│       ├── models/         # Mongoose schemas & indexes
│       ├── routes/         # Auth, project, and check routes
│       ├── scripts/        # Plaintext-to-encrypted header migration script
│       └── services/       # Encryption, URL safety, monitoring, and anomaly logic
├── render.yaml             # Render Blueprint configuration
└── README.md
```

## Local setup

Install Node.js (20+ recommended; 24 supported) and MongoDB connection access. Use two terminals from the repository root.

### Backend

```sh
cd server
npm install
cp .env.example .env
```

Fill in `server/.env` locally (do not commit the file):

```dotenv
PORT=5000
MONGODB_URI=<your-mongodb-connection-string>
JWT_SECRET=<a-long-random-secret>
HEADER_ENCRYPTION_KEY=<32-byte-base64-or-64-hex-key>
CLIENT_URL=http://localhost:5173
```

Generate a 32-byte `HEADER_ENCRYPTION_KEY`:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Start the API:

```sh
npm run dev
```

The health endpoint is `GET http://localhost:5000/api/health` (returns HTTP `200` when MongoDB is connected, `503` when disconnected).

### Encrypting existing plaintext headers (migration)

If you have pre-existing endpoints containing plaintext `headers`, run the idempotent migration script after configuring `HEADER_ENCRYPTION_KEY`:

```sh
cd server
node src/scripts/migrateEncryptHeaders.js --dry-run
node src/scripts/migrateEncryptHeaders.js
```

The script only prints aggregate counts and never logs header names, values, URLs, or secrets.

### Frontend

In a second terminal:

```sh
cd client
npm ci
```

Optionally copy `client/.env.example` to `client/.env.local` to point at a non-default API URL:

```dotenv
VITE_API_URL=http://localhost:5000/api
```

Run the frontend:

```sh
npm run dev
```

Vite prints the local URL (normally `http://localhost:5173`).

### Checks

From `client/`:

```sh
npm run lint
npm run build
```

From `server/`:

```sh
npm test
```

## API reference

Unless noted otherwise, protected routes require:

```http
Authorization: Bearer <jwt-token>
Content-Type: application/json
```

Rate limits: `20` requests / 15 min on `/api/auth`, `300` requests / 15 min on `/api` (excluding `/api/health` and `/api/auth`).

### Health and authentication

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/` | No | API welcome response. |
| `GET` | `/api/health` | No | Server and database status (`200` connected, `503` disconnected). |
| `POST` | `/api/auth/register` | No | Create account (`email`, `password` >= 8 chars). |
| `POST` | `/api/auth/login` | No | Sign in with email and password. |
| `GET` | `/api/auth/me` | Yes | Return the authenticated user's profile (`id`, `email`, `role`, `createdAt`). |

### Projects and dashboard

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/projects` | List projects owned by the authenticated user. |
| `POST` | `/api/projects` | Create a project and its initial `/` endpoint. |
| `GET` | `/api/projects/:projectId` | Read a project and its endpoints (headers masked). |
| `PATCH` | `/api/projects/:projectId` | Update one or more project fields. |
| `DELETE` | `/api/projects/:projectId` | Delete a project, endpoints, and associated check results. |
| `GET` | `/api/projects/dashboard/summary` | Summary counts, real `uptimePercent`, `issues`, and latest endpoint states (headers masked). |
| `GET` | `/api/projects/dashboard/history` | Paginated check history. Query params: `page`, `limit` (`1–100`), `projectId`, `status` (`all` \| `up` \| `down` \| `anomaly`). |

### Endpoints and checks

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/projects/:projectId/endpoints` | Add an endpoint (`path`, `method`, optional `headers`). Headers are encrypted at rest and never returned in plaintext. |
| `GET` | `/api/projects/endpoints/:endpointId` | Read an endpoint with masked `headers` (`"••••••••"`), `headerNames`, and `headerCount`. |
| `PATCH` | `/api/projects/endpoints/:endpointId` | Update `path`, `method`, and/or `headers`. Pass `"••••••••"` to preserve an existing header value; omit a key to delete it. |
| `DELETE` | `/api/projects/endpoints/:endpointId` | Delete an endpoint and its monitoring history. |
| `POST` | `/api/checks/run/:projectId` | Run checks for every endpoint in an active project. |

## Deployment

### Vercel frontend

Deploy the `client/` directory as the Vercel project root. Set the build command to `npm run build` and output directory to `dist`. Configure:

```text
VITE_API_URL=https://<your-render-service-domain>/api
```

Redeploy the frontend after changing `VITE_API_URL`.

### Render backend

Deploy the backend using the existing [render.yaml](render.yaml) Blueprint (`rootDir: server`, `buildCommand: npm install`, `startCommand: npm start`, `healthCheckPath: /api/health`). Set these environment variables in the Render dashboard (never commit real values):

```text
NODE_ENV=production
CLIENT_URL=https://api-sentinel-snowy.vercel.app
MONGODB_URI=<your-mongodb-connection-string>
JWT_SECRET=<a-long-random-secret>
HEADER_ENCRYPTION_KEY=<32-byte-base64-or-64-hex-key>
```

Render injects `PORT` automatically. You can supply comma-separated origins in `CLIENT_URL` if you need multiple allowed frontend domains.

## Screenshots

Screenshots below were captured from the locally running frontend before Phase 2/3 updates using an in-memory UI test fixture.

| View | Screenshot |
| --- | --- |
| Dashboard, desktop | ![API Sentinel dashboard at desktop size](docs/screenshots/dashboard-desktop.png) |
| Login | ![API Sentinel login page](docs/screenshots/login-desktop.png) |
| Registration | ![API Sentinel registration page](docs/screenshots/registration-desktop.png) |
| Dashboard, mobile | ![API Sentinel dashboard at mobile size](docs/screenshots/dashboard-mobile.png) |
