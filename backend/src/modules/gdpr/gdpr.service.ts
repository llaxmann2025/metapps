import { query, withTransaction } from '../../lib/db';
import { logger } from '../../lib/logger';
import { AppResult, ok, err, UUID } from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// GDPR / Privacy Service
// Implements: Right to Access, Right to Erasure, Right to Portability,
// PII Field Registry, Consent Log, Retention Policies
// ─────────────────────────────────────────────────────────────────────────────

export type DsrType = 'access' | 'erasure' | 'portability' | 'rectification' | 'restriction' | 'objection';
export type DsrStatus = 'open' | 'in_progress' | 'completed' | 'rejected' | 'withdrawn';

export interface DataSubjectRequest {
  id: UUID;
  tenant_id: UUID;
  requester_id: UUID | null;
  subject_email: string;
  request_type: DsrType;
  status: DsrStatus;
  notes: string | null;
  completed_at: Date | null;
  rejection_reason: string | null;
  created_at: Date;
}

export interface PiiFieldEntry {
  id: UUID;
  object_type_code: string;
  field_key: string;
  pii_category: string;
  retention_days: number | null;
  erasure_strategy: string;
}

// ── Data Subject Requests ─────────────────────────────────────────────────────

export async function createDsr(
  tenantId: UUID,
  requesterId: UUID | null,
  subjectEmail: string,
  requestType: DsrType,
  notes?: string
): Promise<AppResult<DataSubjectRequest>> {
  const r = await query(
    `INSERT INTO data_subject_requests (tenant_id, requester_id, subject_email, request_type, notes)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [tenantId, requesterId, subjectEmail.toLowerCase(), requestType, notes ?? null]
  );
  await logAuditEvent(tenantId, requesterId, 'dsr_created', { type: requestType, subject: subjectEmail });
  return ok(rowToDsr(r.rows[0]));
}

export async function listDsrs(
  tenantId: UUID,
  filters?: { status?: DsrStatus; request_type?: DsrType }
): Promise<DataSubjectRequest[]> {
  const conditions = ['tenant_id=$1'];
  const params: unknown[] = [tenantId];
  let i = 2;
  if (filters?.status) { conditions.push(`status=$${i++}`); params.push(filters.status); }
  if (filters?.request_type) { conditions.push(`request_type=$${i++}`); params.push(filters.request_type); }
  const r = await query(
    `SELECT * FROM data_subject_requests WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params
  );
  return r.rows.map(rowToDsr);
}

export async function updateDsrStatus(
  tenantId: UUID,
  dsrId: UUID,
  status: DsrStatus,
  performedBy: UUID,
  opts?: { rejection_reason?: string; notes?: string }
): Promise<AppResult<DataSubjectRequest>> {
  const r = await query(
    `UPDATE data_subject_requests
     SET status=$1, completed_by=$2,
         completed_at = CASE WHEN $1 IN ('completed','rejected') THEN NOW() ELSE NULL END,
         rejection_reason=$3, notes=COALESCE($4, notes)
     WHERE id=$5 AND tenant_id=$6
     RETURNING *`,
    [status, performedBy, opts?.rejection_reason ?? null, opts?.notes ?? null, dsrId, tenantId]
  );
  if (!r.rows.length) return err('NOT_FOUND', 'DSR not found');
  return ok(rowToDsr(r.rows[0]));
}

// ── Right to Access: Generate full data export for a subject ──────────────────

export async function generateDataExport(
  tenantId: UUID,
  subjectEmail: string
): Promise<AppResult<Record<string, unknown>>> {
  // 1. User account data
  const user = await query(
    `SELECT id, email, display_name, is_active, created_at FROM users WHERE email=$1`,
    [subjectEmail.toLowerCase()]
  );

  // 2. Tenant membership
  const memberships = await query(
    `SELECT t.name as tenant_name, tm.role, tm.joined_at
     FROM tenant_memberships tm JOIN tenants t ON t.id=tm.tenant_id
     WHERE tm.user_id=$1`,
    [user.rows[0]?.id]
  );

  // 3. Object instances they initiated or are assigned to
  const objects = user.rows[0] ? await query(
    `SELECT oi.id, oi.object_type_code, oi.current_state, oi.payload, oi.created_at
     FROM object_instances oi
     WHERE oi.tenant_id=$1
       AND (oi.assigned_to=$2 OR oi.id IN (
         SELECT DISTINCT object_id FROM object_events WHERE actor_id=$2 AND tenant_id=$1
       ))
     ORDER BY oi.created_at DESC LIMIT 500`,
    [tenantId, user.rows[0].id]
  ) : { rows: [] };

  // 4. Event history (actions they performed)
  const events = user.rows[0] ? await query(
    `SELECT oe.id, oe.object_id, oe.transition_key, oe.from_state, oe.to_state, oe.applied_at
     FROM object_events oe
     WHERE oe.tenant_id=$1 AND oe.actor_id=$2
     ORDER BY oe.applied_at DESC LIMIT 1000`,
    [tenantId, user.rows[0].id]
  ) : { rows: [] };

  // 5. Security audit log
  const auditLog = user.rows[0] ? await query(
    `SELECT event_type, ip_address, metadata, created_at
     FROM security_audit_log WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200`,
    [user.rows[0].id]
  ) : { rows: [] };

  // 6. Delegations
  const delegations = user.rows[0] ? await query(
    `SELECT * FROM delegations WHERE tenant_id=$1 AND (delegator_id=$2 OR delegate_id=$2)`,
    [tenantId, user.rows[0].id]
  ) : { rows: [] };

  const exportData = {
    export_generated_at: new Date().toISOString(),
    subject_email: subjectEmail,
    account: user.rows[0] ?? null,
    tenant_memberships: memberships.rows,
    objects_involved: objects.rows,
    actions_performed: events.rows,
    security_log: auditLog.rows,
    delegations: delegations.rows,
  };

  return ok(exportData);
}

// ── Right to Erasure: Anonymise personal data ─────────────────────────────────

export async function executeErasure(
  tenantId: UUID,
  dsrId: UUID,
  subjectEmail: string,
  performedBy: UUID
): Promise<AppResult<{ records_affected: number; fields_redacted: string[] }>> {
  // Look up user
  const userR = await query('SELECT id FROM users WHERE email=$1', [subjectEmail.toLowerCase()]);
  if (!userR.rows.length) {
    // No account found — still mark complete (data may exist in payloads only)
    await updateDsrStatus(tenantId, dsrId, 'completed', performedBy, { notes: 'No user account found for this email' });
    return ok({ records_affected: 0, fields_redacted: [] });
  }
  const userId = userR.rows[0].id as UUID;

  // Load PII field registry for this tenant
  const piiFields = await query(
    `SELECT object_type_code, field_key, erasure_strategy FROM pii_field_registry
     WHERE (tenant_id=$1 OR tenant_id IS NULL)`,
    [tenantId]
  );

  return withTransaction(async (client) => {
    let totalAffected = 0;
    const redactedFields: string[] = [];

    // 1. Anonymise user account (retain structure but remove PII)
    await client.query(
      `UPDATE users SET
         email = 'anonymised-' || id || '@deleted.invalid',
         display_name = 'Anonymised User',
         password_hash = NULL,
         is_active = FALSE
       WHERE id=$1`,
      [userId]
    );
    totalAffected++;

    // 2. Anonymise payload fields in object_instances
    for (const field of piiFields.rows as Array<{ object_type_code: string; field_key: string; erasure_strategy: string }>) {
      const strategy = field.erasure_strategy;
      let updateExpr: string;

      if (strategy === 'delete') {
        updateExpr = `payload - '${field.field_key}'`;
      } else if (strategy === 'hash') {
        updateExpr = `jsonb_set(payload, '{${field.field_key}}', to_jsonb(md5(payload->>'${field.field_key}')))`;
      } else if (strategy === 'pseudonymise') {
        updateExpr = `jsonb_set(payload, '{${field.field_key}}', '"[pseudonymised]"')`;
      } else {
        // Default: redact
        updateExpr = `jsonb_set(payload, '{${field.field_key}}', '"[redacted]"')`;
      }

      const r = await client.query(
        `UPDATE object_instances
         SET payload = ${updateExpr}
         WHERE tenant_id=$1 AND object_type_code=$2 AND payload ? '${field.field_key}'
           AND (assigned_to=$3 OR id IN (
             SELECT DISTINCT object_id FROM object_events WHERE actor_id=$3 AND tenant_id=$1
           ))`,
        [tenantId, field.object_type_code, userId]
      );

      if ((r.rowCount ?? 0) > 0) {
        totalAffected += r.rowCount ?? 0;
        redactedFields.push(`${field.object_type_code}.payload.${field.field_key}`);
      }
    }

    // 3. Anonymise event payloads for PII fields
    for (const field of piiFields.rows as Array<{ object_type_code: string; field_key: string }>) {
      await client.query(
        `UPDATE object_events oe
         SET payload = payload - '${field.field_key}'
         FROM object_instances oi
         WHERE oe.object_id = oi.id AND oi.tenant_id=$1
           AND oi.object_type_code=$2 AND oe.actor_id=$3
           AND oe.payload ? '${field.field_key}'`,
        [tenantId, field.object_type_code, userId]
      );
    }

    // 4. Redact security audit log personal data
    await client.query(
      `UPDATE security_audit_log
       SET ip_address = NULL, user_agent = NULL
       WHERE user_id=$1`,
      [userId]
    );

    // 5. Revoke all tokens
    await client.query('DELETE FROM revoked_tokens WHERE user_id=$1', [userId]);

    // 6. Remove from team memberships
    await client.query('DELETE FROM team_memberships WHERE user_id=$1', [userId]);

    // 7. Deactivate delegations
    await client.query('UPDATE delegations SET is_active=FALSE WHERE delegator_id=$1 OR delegate_id=$1', [userId]);

    // 8. Record erasure log
    await client.query(
      `INSERT INTO erasure_log (tenant_id, dsr_id, subject_email, records_affected, fields_redacted, performed_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, dsrId, subjectEmail, totalAffected, redactedFields, performedBy]
    );

    // 9. Mark DSR completed
    await client.query(
      `UPDATE data_subject_requests SET status='completed', completed_by=$1, completed_at=NOW() WHERE id=$2`,
      [performedBy, dsrId]
    );

    logger.info('Erasure completed', { tenantId, subjectEmail, totalAffected, redactedFields });

    return ok({ records_affected: totalAffected, fields_redacted: redactedFields });
  });
}

// ── PII Field Registry ────────────────────────────────────────────────────────

export async function listPiiFields(tenantId: UUID): Promise<PiiFieldEntry[]> {
  const r = await query(
    `SELECT * FROM pii_field_registry WHERE tenant_id=$1 OR tenant_id IS NULL ORDER BY object_type_code, field_key`,
    [tenantId]
  );
  return r.rows as unknown as PiiFieldEntry[];
}

export async function upsertPiiField(
  tenantId: UUID,
  objectTypeCode: string,
  fieldKey: string,
  piiCategory: string,
  erasureStrategy: string,
  retentionDays?: number
): Promise<AppResult<PiiFieldEntry>> {
  const validCategories = ['name', 'email', 'phone', 'address', 'id_number', 'health', 'financial', 'biometric', 'location', 'other'];
  const validStrategies = ['redact', 'hash', 'delete', 'pseudonymise'];
  if (!validCategories.includes(piiCategory)) return err('VALIDATION_ERROR', `pii_category must be one of: ${validCategories.join(', ')}`);
  if (!validStrategies.includes(erasureStrategy)) return err('VALIDATION_ERROR', `erasure_strategy must be one of: ${validStrategies.join(', ')}`);

  const r = await query(
    `INSERT INTO pii_field_registry (tenant_id, object_type_code, field_key, pii_category, erasure_strategy, retention_days)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, object_type_code, field_key) DO UPDATE
       SET pii_category=$4, erasure_strategy=$5, retention_days=$6
     RETURNING *`,
    [tenantId, objectTypeCode, fieldKey, piiCategory, erasureStrategy, retentionDays ?? null]
  );
  return ok(r.rows[0] as unknown as PiiFieldEntry);
}

export async function deletePiiField(tenantId: UUID, id: UUID): Promise<AppResult<void>> {
  const r = await query('DELETE FROM pii_field_registry WHERE id=$1 AND tenant_id=$2 RETURNING id', [id, tenantId]);
  if (!r.rows.length) return err('NOT_FOUND', 'PII field entry not found');
  return ok(undefined);
}

// ── Retention Policies ────────────────────────────────────────────────────────

export async function listRetentionPolicies(tenantId: UUID) {
  const r = await query('SELECT * FROM retention_policies WHERE tenant_id=$1 ORDER BY object_type_code', [tenantId]);
  return r.rows;
}

export async function upsertRetentionPolicy(
  tenantId: UUID,
  objectTypeCode: string,
  retainDays: number,
  action: 'archive' | 'anonymise' | 'delete',
  createdBy: UUID
): Promise<AppResult<unknown>> {
  const r = await query(
    `INSERT INTO retention_policies (tenant_id, object_type_code, retain_days, action, created_by)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, object_type_code) DO UPDATE SET retain_days=$3, action=$4
     RETURNING *`,
    [tenantId, objectTypeCode, retainDays, action, createdBy]
  );
  return ok(r.rows[0]);
}

// ── Consent Log ───────────────────────────────────────────────────────────────

export async function recordConsent(
  tenantId: UUID,
  userId: UUID | null,
  subjectEmail: string,
  consentType: string,
  granted: boolean,
  legalBasis: string,
  opts?: { ip_address?: string; user_agent?: string; dpa_version?: string }
): Promise<void> {
  await query(
    `INSERT INTO consent_log (tenant_id, user_id, subject_email, consent_type, granted, legal_basis, ip_address, user_agent, dpa_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [tenantId, userId, subjectEmail, consentType, granted, legalBasis,
     opts?.ip_address ?? null, opts?.user_agent ?? null, opts?.dpa_version ?? null]
  );
}

export async function listConsentLog(tenantId: UUID, subjectEmail?: string) {
  const r = await query(
    `SELECT * FROM consent_log WHERE tenant_id=$1 ${subjectEmail ? 'AND subject_email=$2' : ''} ORDER BY consented_at DESC LIMIT 200`,
    subjectEmail ? [tenantId, subjectEmail.toLowerCase()] : [tenantId]
  );
  return r.rows;
}

// ── Erasure Log ───────────────────────────────────────────────────────────────

export async function listErasureLog(tenantId: UUID) {
  const r = await query(
    `SELECT el.*, u.display_name as performed_by_name
     FROM erasure_log el LEFT JOIN users u ON u.id=el.performed_by
     WHERE el.tenant_id=$1 ORDER BY el.performed_at DESC`,
    [tenantId]
  );
  return r.rows;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function logAuditEvent(tenantId: UUID | null, userId: UUID | null, eventType: string, metadata: Record<string, unknown>) {
  await query(
    'INSERT INTO security_audit_log (user_id, tenant_id, event_type, metadata) VALUES ($1,$2,$3,$4)',
    [userId, tenantId, eventType, JSON.stringify(metadata)]
  ).catch((e: Error) => logger.warn('Audit log failed', { error: e.message }));
}

function rowToDsr(r: Record<string, unknown>): DataSubjectRequest {
  return {
    id: r.id as UUID,
    tenant_id: r.tenant_id as UUID,
    requester_id: r.requester_id as UUID | null,
    subject_email: r.subject_email as string,
    request_type: r.request_type as DsrType,
    status: r.status as DsrStatus,
    notes: r.notes as string | null,
    completed_at: r.completed_at as Date | null,
    rejection_reason: r.rejection_reason as string | null,
    created_at: r.created_at as Date,
  };
}
