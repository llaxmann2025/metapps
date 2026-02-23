import client from 'prom-client';

// ─────────────────────────────────────────────────────────────────────────────
// Metrics — Prometheus-compatible, cloud-agnostic
// Exposed on GET /metrics for scraping by CloudWatch Container Insights,
// Azure Monitor, GCP Managed Prometheus, or self-hosted Prometheus.
// ─────────────────────────────────────────────────────────────────────────────

client.collectDefaultMetrics({ prefix: 'greenfield_' });

export const registry = client.register;

// ── Valve metrics ─────────────────────────────────────────────────────────────

export const valveLatency = new client.Histogram({
  name: 'greenfield_valve_duration_seconds',
  help: 'Time from append_event call to commit',
  labelNames: ['tenant_id', 'object_type_code', 'transition_key', 'ok'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});

export const valveCounter = new client.Counter({
  name: 'greenfield_valve_total',
  help: 'Total append_event calls',
  labelNames: ['tenant_id', 'object_type_code', 'transition_key', 'result'],
});

export const eventThroughput = new client.Counter({
  name: 'greenfield_events_committed_total',
  help: 'Total events committed',
  labelNames: ['tenant_id', 'object_type_code'],
});

// ── Effects metrics ───────────────────────────────────────────────────────────

export const effectsQueueDepth = new client.Gauge({
  name: 'greenfield_effects_queue_depth',
  help: 'Current depth of effects processing queue',
});

export const deadLetterCount = new client.Gauge({
  name: 'greenfield_effects_dead_letter_count',
  help: 'Number of effects in dead letter queue',
});

// ── API metrics ───────────────────────────────────────────────────────────────

export const httpRequestDuration = new client.Histogram({
  name: 'greenfield_http_request_duration_seconds',
  help: 'HTTP request duration',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});

export const activeConnections = new client.Gauge({
  name: 'greenfield_active_connections',
  help: 'Active HTTP connections',
});

// ── LLM metrics ───────────────────────────────────────────────────────────────

export const llmLatency = new client.Histogram({
  name: 'greenfield_llm_duration_seconds',
  help: 'LLM proposal generation duration',
  buckets: [1, 5, 10, 20, 30, 60],
});
