import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, extractError } from '../lib/api';
import toast from 'react-hot-toast';
import type { ObjectInstance, Transition, PaginatedResult, Notification, LlmProposal } from '../types';

// ── Generic typed fetcher ─────────────────────────────────────────────────────
export function useGet<T>(key: string[], url: string, params?: Record<string, unknown>, opts?: { enabled?: boolean }) {
  return useQuery<T>({
    queryKey: key,
    queryFn: async () => {
      const res = await api.get<{ ok: true; data: T }>(url, { params });
      return res.data.data;
    },
    enabled: opts?.enabled !== false,
  });
}

// ── Workbench ─────────────────────────────────────────────────────────────────
export function usePlan() {
  return useGet<{ workstep: unknown; initiation_transition: Transition; object_type_name: string }[]>(
    ['workbench', 'plan'], '/api/v1/workbench/plan'
  );
}

export function useWorkQueue(params: Record<string, unknown>) {
  return useGet<PaginatedResult<ObjectInstance>>(
    ['workbench', 'queue', JSON.stringify(params)],
    '/api/v1/objects', params
  );
}

export function useObject(id: string) {
  return useGet<import('../types').EnrichedObject>(['objects', id], `/api/v1/objects/${id}`, undefined, { enabled: !!id });
}

export function useObjectEvents(id: string) {
  return useGet<unknown[]>(['objects', id, 'events'], `/api/v1/objects/${id}/events`, undefined, { enabled: !!id });
}

// ── Valve ─────────────────────────────────────────────────────────────────────
export function useAppendEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: {
      object_type_code: string; transition_key: string;
      idempotency_key: string; payload: Record<string, unknown>;
      object_id?: string; assigned_to?: string;
    }) => {
      const res = await api.post('/api/v1/objects/events', body);
      return res.data.data as { object_id: string; to_state: string; replayed: boolean };
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['workbench'] });
      qc.invalidateQueries({ queryKey: ['objects', data.object_id] });
      toast.success(data.replayed ? 'Already processed (replayed)' : 'Action completed');
    },
    onError: (err) => toast.error(extractError(err)),
  });
}

// ── Dictionary ────────────────────────────────────────────────────────────────
export function useObjectTypes(activeOnly = false) {
  return useGet<import('../types').ObjectType[]>(
    ['dictionary', 'object-types', String(activeOnly)],
    '/api/v1/dictionary/object-types',
    activeOnly ? { active_only: 'true' } : undefined
  );
}

export function useTransitions(objectTypeCode?: string, activeOnly = false) {
  return useGet<Transition[]>(
    ['dictionary', 'transitions', objectTypeCode ?? 'all', String(activeOnly)],
    '/api/v1/dictionary/transitions',
    { ...(objectTypeCode ? { object_type_code: objectTypeCode } : {}), ...(activeOnly ? { active_only: 'true' } : {}) }
  );
}

export function useWorksteps(objectTypeCode?: string) {
  return useGet<import('../types').Workstep[]>(
    ['dictionary', 'worksteps', objectTypeCode ?? 'all'],
    '/api/v1/dictionary/worksteps',
    objectTypeCode ? { object_type_code: objectTypeCode } : undefined
  );
}

// ── Notifications ─────────────────────────────────────────────────────────────
export function useNotifications(unreadOnly = false) {
  return useGet<{ data: Notification[]; total: number }>(
    ['notifications', String(unreadOnly)],
    '/api/v1/notifications',
    { unread_only: unreadOnly ? 'true' : 'false' }
  );
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.patch(`/api/v1/notifications/${id}/read`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

// ── LLM proposals ─────────────────────────────────────────────────────────────
export function useLlmProposals() {
  return useGet<LlmProposal[]>(['llm', 'proposals'], '/api/v1/llm/proposals');
}

export function useCreateProposal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (description: string) => api.post('/api/v1/llm/proposals', { description }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['llm'] }); toast.success('Proposal submitted'); },
    onError: (err) => toast.error(extractError(err)),
  });
}

export function useLoadProposal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/llm/proposals/${id}/load`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['dictionary'] }); toast.success('Draft loaded into Dictionary Studio'); },
    onError: (err) => toast.error(extractError(err)),
  });
}

// ── Users & Teams ─────────────────────────────────────────────────────────────
export function useUsers() {
  return useGet<import('../types').User[]>(['users'], '/api/v1/users');
}

export function useTeams() {
  return useGet<import('../types').Team[]>(['teams'], '/api/v1/teams');
}

export function useDelegations() {
  return useGet<import('../types').Delegation[]>(['delegations'], '/api/v1/delegations');
}

// ── Reports ───────────────────────────────────────────────────────────────────
export function useReportObjectsByState() {
  return useGet<{ object_type_code: string; current_state: string; count: string }[]>(
    ['reports', 'objects-by-state'], '/api/v1/reports/objects-by-state'
  );
}

export function useReportSlaCompliance() {
  return useGet<{ object_type_code: string; compliant: string; breached: string }[]>(
    ['reports', 'sla-compliance'], '/api/v1/reports/sla-compliance'
  );
}

export function useReportTransitionVolume(days = 30) {
  return useGet<{ transition_key: string; count: string; day: string }[]>(
    ['reports', 'transition-volume', String(days)], '/api/v1/reports/transition-volume', { days: String(days) }
  );
}

// ── Blueprint Studio hooks ────────────────────────────────────────────────────

export function useBlueprintSessions() {
  return useGet<BlueprintSessionSummary[]>(['blueprint-sessions'], '/api/v1/blueprint/sessions');
}

export function useBlueprintSession(sessionId: string) {
  return useGet<BlueprintSessionSummary>(['blueprint-session', sessionId], `/api/v1/blueprint/sessions/${sessionId}`, {}, { enabled: !!sessionId });
}

export function useBlueprintIntent(sessionId: string) {
  return useGet<BlueprintIntentRow>(['blueprint-intent', sessionId], `/api/v1/blueprint/sessions/${sessionId}/intent`, {}, { enabled: !!sessionId });
}

export function useBlueprintReadiness(sessionId: string) {
  return useGet<ReadinessReport>(['blueprint-readiness', sessionId], `/api/v1/blueprint/sessions/${sessionId}/readiness`, {}, { enabled: !!sessionId });
}

export function useBlueprintGenerations(sessionId: string) {
  return useGet<BlueprintGenerationRow[]>(['blueprint-generations', sessionId], `/api/v1/blueprint/sessions/${sessionId}/generations`, {}, { enabled: !!sessionId });
}

export function useBlueprintCommits(sessionId: string) {
  return useGet<BlueprintCommitRow[]>(['blueprint-commits', sessionId], `/api/v1/blueprint/sessions/${sessionId}/commits`, {}, { enabled: !!sessionId });
}

// Stub types for hooks (full types in ../types)
type BlueprintSessionSummary = import('../types').BlueprintSession;
type BlueprintIntentRow = import('../types').BlueprintIntent;
type BlueprintGenerationRow = import('../types').BlueprintGeneration;
type BlueprintCommitRow = import('../types').BlueprintCommit;
type ReadinessReport = import('../types').ReadinessReport;
