# API Sentinel

API Sentinel is a web application for registering API projects and endpoints, running scheduled health checks, and reviewing uptime, latency, and anomalies from a dashboard.

**Production frontend:** [api-sentinel-snowy.vercel.app](https://api-sentinel-snowy.vercel.app)

## Problem and objectives

Teams need a quick way to notice when an API stops responding, returns an unexpected status, or becomes slow. API Sentinel centralizes endpoint monitoring and recent check results so that issues are easier to spot.

The project aims to:

- Let each user manage their own API projects and monitored endpoints.
- Run periodic and manual checks and retain their results.
- Summarize endpoint availability, latency, and anomalous results.
- Provide a small dashboard that works across desktop and mobile widths.

## Features

- Email and password registration and login with bearer-token authentication.
- Create, edit, pause, and delete projects.
- Add, edit, and delete endpoints using `GET`, `POST`, `PUT`, or `DELETE`.
- Scheduled checks and manual project checks.
- Dashboard summaries, recent monitoring history, and anomaly details.
- Request validation, rate limiting, and basic security headers on the API.

## Technology

- **Frontend:** React 19, TypeScript, Vite, CSS.
- **Backend:** Node.js, Express 5, Mongoose, MongoDB.
- **Authentication and validation:** JSON Web Tokens, bcryptjs, Zod.
- **Deployment:** Vercel for the frontend; Railway for the backend.

## Architecture

```mermaid
flowchart LR
    Browser[React and Vite frontend<br/>Vercel] -->|JSON API<br/>Bearer token| API[Express backend<br/>Railway]
    API --> DB[(MongoDB)]
    API -->|Scheduled and manual HTTP checks| Target[Monitored APIs]
    API -->|Check results and dashboard data| Browser
```

The browser calls the Express API using `VITE_API_URL`. The API stores users, projects, endpoints, and check results in MongoDB. Monitoring checks call the configured endpoint URLs and save the responses for the dashboard.

## Repository layout

```text
.
├── client/
│   ├── public/             # Static assets
│   └── src/                # React app, styles, and assets
├── server/
│   └── src/
│       ├── middleware/     # Authentication middleware
│       ├── models/         # Mongoose schemas
│       ├── routes/         # Auth, project, and check routes
│       └── services/       # Monitoring and anomaly logic
└── README.md
```

## Local setup

Install a current Node.js release and MongoDB connection access. Use two terminals from the repository root.

### Backend

```sh
cd server
npm install
```

Create `server/.env` locally with these names and your own values. Do not commit the file:

```dotenv
PORT=5000
MONGODB_URI=<your-mongodb-connection-string>
JWT_SECRET=<a-long-random-secret>
CLIENT_URL=http://localhost:5173
```

Start the API:

```sh
npm run dev
```

The API uses `PORT` when provided and otherwise listens on port `5000`. It requires `MONGODB_URI` and `JWT_SECRET` at startup. The health endpoint is `GET http://localhost:5000/api/health`.

### Frontend

In a second terminal:

```sh
cd client
npm install
```

Optionally create `client/.env.local` to point at a non-default API URL:

```dotenv
VITE_API_URL=http://localhost:5000/api
```

Run the frontend:

```sh
npm run dev
```

Vite prints the local URL, normally `http://localhost:5173`. The frontend falls back to `http://localhost:5000/api` when `VITE_API_URL` is not set.

### Checks

Run frontend lint and build from `client/`:

```sh
npm run lint
npm run build
```

Run backend tests from `server/`:

```sh
npm test
```

## API reference

Unless noted otherwise, protected routes require:

```http
Authorization: Bearer <jwt-token>
Content-Type: application/json
```

Responses use JSON. Authentication tokens expire after seven days. The API applies a limit of 100 requests per 15 minutes to requests under `/api`.

### Health and authentication

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/` | No | API welcome response. |
| `GET` | `/api/health` | No | Server and database status. |
| `POST` | `/api/auth/register` | No | Create account. Body: `{ "email": "user@example.com", "password": "<8+ characters>" }`. |
| `POST` | `/api/auth/login` | No | Sign in with the same email/password fields. |

Successful registration returns `201`; login returns `200`. Both return a `token` and a basic `user` object. Invalid credentials return an error response.

### Projects and dashboard

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/projects` | List projects owned by the authenticated user. |
| `POST` | `/api/projects` | Create a project and its initial `/` endpoint. |
| `GET` | `/api/projects/:projectId` | Read a project and its endpoints. |
| `PATCH` | `/api/projects/:projectId` | Update one or more project fields. |
| `DELETE` | `/api/projects/:projectId` | Delete a project, endpoints, and associated check results. |
| `GET` | `/api/projects/dashboard/summary` | Get dashboard counts and endpoint latest results. |
| `GET` | `/api/projects/dashboard/history` | Get up to 100 recent check results. |

Project create fields: `name` (required), `baseUrl` (required HTTP or HTTPS URL), `description`, `expectedStatus`, and `active`. Project updates accept a non-empty subset of those fields.

### Endpoints and checks

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/projects/:projectId/endpoints` | Add an endpoint. Body: `{ "path": "/health", "method": "GET" }`; method defaults to `GET`. |
| `GET` | `/api/projects/endpoints/:endpointId` | Read an endpoint. |
| `PATCH` | `/api/projects/endpoints/:endpointId` | Update endpoint `path`, `method`, and/or `headers`. |
| `DELETE` | `/api/projects/endpoints/:endpointId` | Delete an endpoint and its monitoring history. |
| `POST` | `/api/checks/run/:projectId` | Run checks for every endpoint in a project. |

Supported endpoint methods are `GET`, `POST`, `PUT`, and `DELETE`. Project and endpoint routes are scoped to the authenticated user.

## Deployment

### Vercel frontend

Deploy the `client/` directory as the Vercel project root. Set the production build command to `npm run build` and the output directory to `dist`. Configure this build-time environment variable with the public Railway API base URL, including `/api`:

```text
VITE_API_URL=https://<your-railway-service-domain>/api
```

Set the backend's `CLIENT_URL` to the deployed Vercel origin so CORS allows the frontend. Redeploy the frontend after changing `VITE_API_URL`.

### Railway backend

Deploy the `server/` directory as the backend service root. Use `npm install` to install dependencies and `npm start` to start the server. Set these variables in Railway's service environment:

```text
MONGODB_URI=<your-mongodb-connection-string>
JWT_SECRET=<a-long-random-secret>
CLIENT_URL=https://api-sentinel-snowy.vercel.app
NODE_ENV=production
```

Railway provides `PORT` to the service. The backend reads that variable and falls back to `5000` for local use. Keep secrets in the deployment provider's environment settings and never add their values to this repository.

## Screenshots

Screenshots below were captured from the locally running frontend in a real browser. Dashboard screenshots use an in-memory UI test fixture; they contain no production or user data.

| View | Screenshot |
| --- | --- |
| Dashboard, desktop | ![API Sentinel dashboard at desktop size](docs/screenshots/dashboard-desktop.png) |
| Login | ![API Sentinel login page](docs/screenshots/login-desktop.png) |
| Registration | ![API Sentinel registration page](docs/screenshots/registration-desktop.png) |
| Dashboard, mobile | ![API Sentinel dashboard at mobile size](docs/screenshots/dashboard-mobile.png) |
