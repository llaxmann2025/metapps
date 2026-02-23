# Greenfield Platform

A multi-tenant, event-sourced workflow platform. Define arbitrary business workflows in a dictionary, execute them through a unified Workbench, and manage everything through role-separated admin UIs.

---

## Quick Start (Docker — recommended)

### Prerequisites
- Docker & Docker Compose v2
- Node.js 20+ (only needed if running outside Docker)

### Step 1 — Clone and configure

```bash
# Copy and edit environment config
cp .env.example backend/.env
```

At minimum, set in `backend/.env`:
```
JWT_SECRET=<generate with: openssl rand -hex 32>
```

Everything else has working defaults for local development.

### Step 2 — Start everything

```bash
# This starts postgres, redis, runs migrations automatically, then starts API + frontend
npm run docker:up
```

The `migrate` service runs first and exits. The `api` service only starts after migrations complete.

Watch logs:
```bash
docker compose -f infra/docker/docker-compose.yml logs -f api
```

### Step 3 — Create your first admin account

**Option A — Use the setup wizard (browser)**

Visit: http://localhost:5173/setup

Fill in email, name, and password (min 12 chars). This creates the first global admin. The setup endpoint is disabled once an admin exists.

**Option B — Run the seed script (pre-built demo data)**

```bash
docker compose -f infra/docker/docker-compose.yml --profile seed up seed
```

This creates:

| Role          | Email                  | Password           |
|---------------|------------------------|--------------------|
| Global Admin  | admin@greenfield.io    | Admin@Greenfield1  |
| Tenant Admin  | admin@acme.io          | TenantAdmin@1      |
| Member        | morgan@acme.io         | Member@123         |

**Option C — Manual API call**

```bash
curl -X POST http://localhost:4000/api/v1/setup \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","display_name":"Admin","password":"StrongPass123!"}'
```

### Step 4 — Log in

Visit: http://localhost:5173/login

- **Global admin**: leave Tenant ID blank → lands on Platform Admin
- **Tenant user**: enter your Tenant UUID in the Tenant ID field → lands on Workbench

---

## Development (Local, no Docker)

```bash
# 1. Install dependencies
npm install

# 2. Set up env
cp .env.example backend/.env
# Edit backend/.env — set DATABASE_URL and REDIS_URL to your local instances

# 3. Migrate
npm run migrate

# 4. (Optional) Seed demo data
npm run seed

# 5. Start both backend and frontend
npm run dev
```

Backend runs on http://localhost:4000  
Frontend runs on http://localhost:5173

---

## First-Run Workflow

```
1. POST /api/v1/setup           → creates global_admin account
2. Login at /login (no Tenant ID)  → arrives at Platform Admin (/platform)
3. Create a tenant              → copy the tenant UUID
4. Log out
5. Log in again with Tenant ID  → arrives at Workbench
6. Go to Dictionary → AI Draft  → describe a workflow, generate, load
7. Publish the object type
8. Use Workbench to create and process objects
```

---

## API Reference

### Authentication

All requests (except `/api/v1/setup`, `/api/v1/auth/login`, `/api/v1/auth/refresh`) require:

```
Authorization: Bearer <access_token>
X-Tenant-ID: <tenant_uuid>      # omit for global admin calls
```

**Login**
```http
POST /api/v1/auth/login
Content-Type: application/json

{ "email": "user@example.com", "password": "...", "tenant_id": "<uuid>" }
```

Response: `{ ok: true, data: { access_token, refresh_token, expires_in, token_type } }`

**Bootstrap (first admin only)**
```http
POST /api/v1/setup
Content-Type: application/json

{ "email": "admin@example.com", "display_name": "Admin", "password": "StrongPass123!" }
```

Returns 403 if any global admin already exists.

**Refresh**
```http
POST /api/v1/auth/refresh
{ "refresh_token": "..." }
```

### Core Workflow API

**Append event (The Valve)**
```http
POST /api/v1/objects/events
Authorization: Bearer <token>
X-Tenant-ID: <tenant_uuid>
Idempotency-Key: <uuid>         # required — prevents duplicate submissions

{
  "object_type_code": "leave_request",
  "transition_key": "submit",
  "object_id": null,            # null for initiations, UUID for existing objects
  "payload": { "days_requested": 5, "reason": "Holiday" }
}
```

### Key Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/v1/setup` | Bootstrap first global admin |
| POST | `/api/v1/auth/login` | Authenticate |
| GET | `/api/v1/me` | Get own actor context |
| GET | `/api/v1/tenants` | List tenants (global admin) |
| POST | `/api/v1/tenants` | Create tenant (global admin) |
| POST | `/api/v1/tenants/:id/suspend` | Suspend/activate tenant |
| GET | `/api/v1/users` | List tenant members |
| POST | `/api/v1/users` | Add user to tenant |
| POST | `/api/v1/objects/events` | Append workflow event |
| GET | `/api/v1/objects` | Query objects |
| GET | `/api/v1/workbench/plan` | Get available actions |
| GET | `/api/v1/llm/presets` | List AI domain presets |
| POST | `/api/v1/llm/proposals/with-preset` | Generate AI workflow draft |
| POST | `/api/v1/llm/proposals/:id/refine` | Iterate on AI draft |
| GET | `/api/v1/gdpr/requests` | List data subject requests |
| POST | `/api/v1/gdpr/requests/:id/erase` | Execute right-to-erasure |

---

## Role Model

| Role | Scope | Permissions |
|------|-------|-------------|
| `global_admin` | Platform | Manage tenants, all global settings, act as admin in any tenant |
| `global_viewer` | Platform | Read-only platform access |
| `tenant_admin` | Tenant | Full tenant management: users, teams, dictionary, admin settings |
| `member` | Tenant | Work objects, initiate permitted transitions |
| `viewer` | Tenant | Read-only access to objects |

Global admins log in **without** a Tenant ID and are redirected to `/platform`. To work within a specific tenant, log in again providing the Tenant ID.

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                   React SPA (Vite)                   │
│  Workbench │ Dictionary │ Admin │ GDPR │ Platform    │
└──────────────────────┬──────────────────────────────┘
                       │ REST / JSON
┌──────────────────────▼──────────────────────────────┐
│               Express API (TypeScript)               │
│                                                      │
│  ┌─────────┐  ┌──────────┐  ┌──────────┐           │
│  │  Valve  │  │Dictionary│  │  Auth +  │           │
│  │(events) │  │  Studio  │  │  RBAC    │           │
│  └────┬────┘  └──────────┘  └──────────┘           │
│       │                                              │
│  ┌────▼────┐  ┌──────────┐  ┌──────────┐           │
│  │ Effects │  │   LLM    │  │   GDPR   │           │
│  │ Runner  │  │ Drafter  │  │  Module  │           │
│  └─────────┘  └──────────┘  └──────────┘           │
└──────────┬───────────────────────┬──────────────────┘
           │                       │
    ┌──────▼──────┐         ┌──────▼──────┐
    │  PostgreSQL  │         │    Redis     │
    │  (RLS, WAL) │         │  (sessions) │
    └─────────────┘         └─────────────┘
```

**Key design principles:**
- **Append-only events**: object state is computed from events, never mutated in place
- **Idempotent Valve**: duplicate events rejected via fingerprint + Idempotency-Key
- **Row-Level Security**: PostgreSQL enforces tenant isolation at the database layer
- **LLM never in runtime path**: AI only assists dictionary authoring, never executes

---

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | ✅ | — | PostgreSQL connection string |
| `REDIS_URL` | ✅ | — | Redis connection string |
| `JWT_SECRET` | ✅ | — | Min 32 chars. `openssl rand -hex 32` |
| `NODE_ENV` | — | `development` | `development` or `production` |
| `PORT` | — | `3000` | API port |
| `LLM_PROVIDER` | — | `anthropic` | `anthropic` \| `openai` \| `azure_openai` \| `openai_compatible` |
| `LLM_API_KEY` | — | — | API key for chosen LLM provider |
| `LLM_MODEL` | — | `claude-sonnet-4-6` | Model name for chosen provider |
| `MAILER_PROVIDER` | — | `console` | `console` \| `smtp` \| `ses` \| `sendgrid` |
| `CORS_ORIGIN` | — | `http://localhost:5173` | Comma-separated allowed origins |
| `DATABASE_SSL` | — | `false` | Set `true` for RDS/Azure managed Postgres |

See `.env.example` for full documentation.

---

## Testing

```bash
# All tests
npm test

# Unit tests only (fast, no DB)
npm run test:unit

# With coverage
cd backend && npx jest --coverage
```

---

## Deployment

### Docker Compose (Production)

```bash
# 1. Set production env vars
cp .env.example backend/.env
# Edit: NODE_ENV=production, strong JWT_SECRET, real DATABASE_URL, REDIS_URL

# 2. Start (migrations run automatically before API)
docker compose -f infra/docker/docker-compose.yml up -d

# 3. Create first admin (one-time)
curl -X POST https://your-domain.com/api/v1/setup \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@yourco.com","display_name":"Admin","password":"<strong-password>"}'
```

### Kubernetes

```bash
kubectl apply -f infra/k8s/greenfield.yaml
```

Edit the ConfigMap and Secret in the manifest before applying.

### Cloud Infrastructure (Terraform)

```bash
# AWS
cd infra/terraform/modules/aws
terraform init && terraform plan && terraform apply

# Azure
cd infra/terraform/modules/azure
terraform init && terraform plan && terraform apply
```
#   m e t a p p s  
 