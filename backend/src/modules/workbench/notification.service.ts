import { query } from '../../lib/db';
import { UUID, Notification, PaginatedResult } from '../../lib/types';

export async function createInAppNotification(
  tenantId: UUID,
  recipientId: UUID,
  objectId: UUID | null,
  eventId: UUID | null,
  title: string,
  body: string,
  actionUrl?: string
): Promise<void> {
  await query(
    `INSERT INTO notifications (tenant_id, recipient_id, object_id, event_id, title, body, action_url)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [tenantId, recipientId, objectId, eventId, title, body, actionUrl ?? null]
  );
}

export async function listNotifications(
  tenantId: UUID,
  userId: UUID,
  unreadOnly = false,
  limit = 50
): Promise<PaginatedResult<Notification>> {
  const conditions = ['tenant_id = $1', 'recipient_id = $2'];
  const params: unknown[] = [tenantId, userId];
  if (unreadOnly) conditions.push('is_read = FALSE');

  const total = await query(
    `SELECT COUNT(*) FROM notifications WHERE ${conditions.join(' AND ')}`,
    params
  );

  const result = await query(
    `SELECT * FROM notifications WHERE ${conditions.join(' AND ')}
     ORDER BY is_read ASC, created_at DESC LIMIT $${params.length + 1}`,
    [...params, limit]
  );

  return {
    data: result.rows as unknown as Notification[],
    next_cursor: null,
    total: parseInt(total.rows[0].count as string),
  };
}

export async function markNotificationRead(
  tenantId: UUID,
  notificationId: UUID,
  userId: UUID
): Promise<void> {
  await query(
    `UPDATE notifications SET is_read = TRUE
     WHERE id = $1 AND tenant_id = $2 AND recipient_id = $3`,
    [notificationId, tenantId, userId]
  );
}

export async function markAllNotificationsRead(
  tenantId: UUID,
  userId: UUID
): Promise<void> {
  await query(
    `UPDATE notifications SET is_read = TRUE
     WHERE tenant_id = $1 AND recipient_id = $2 AND is_read = FALSE`,
    [tenantId, userId]
  );
}
