import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { v4 as uuidv4 } from 'uuid';
import { Link } from 'react-router-dom';
import AppLayout from '../components/layout/AppLayout';
import StateBadge from '../components/ui/StateBadge';
import FormRenderer from '../components/workbench/FormRenderer';
import { usePlan, useWorkQueue, useObject, useObjectEvents, useAppendEvent } from '../hooks/useApi';
import { useAuthStore } from '../lib/api';
import type { ObjectInstance, Transition, EnrichedObject } from '../types';
import { formatDistanceToNow } from 'date-fns';


type Tab = 'plan' | 'work' | 'review';

export default function WorkbenchPage() {
  const [tab, setTab] = useState<Tab>('work');
  const [selectedObject, setSelectedObject] = useState<string | null>(null);
  const [initiating, setInitiating] = useState<{ transition: Transition; typeName: string } | null>(null);
  const { tenant_id, actor } = useAuthStore();

  if (!tenant_id && actor?.is_global_admin) {
    return (
      <AppLayout>
        <div className="flex items-center justify-center h-full p-8">
          <div className="max-w-md text-center space-y-4">
            <div className="text-5xl">🌐</div>
            <h2 className="text-lg font-semibold text-slate-700 dark:text-slate-600">You're logged in as Platform Admin</h2>
            <p className="text-slate-400 dark:text-slate-600 text-sm">
              To use the Workbench you need to be in a tenant context. Create a tenant from Platform Admin,
              then log in again providing the Tenant ID.
            </p>
            <Link to="/platform" className="btn-primary inline-block">Go to Platform Admin →</Link>
          </div>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="flex h-full">
        {/* Left panel */}
        <div className="flex-1 flex flex-col border-r border-slate-200 dark:border-gray-800 min-w-0">
          <div className="flex border-b border-slate-200 dark:border-gray-800 px-4">
            {(['plan', 'work', 'review'] as Tab[]).map((t) => (
              <button key={t} onClick={() => setTab(t)}
                className={`px-4 py-3 text-sm font-medium transition-colors border-b-2 -mb-px capitalize ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-500'}`}>
                {t === 'plan' ? '🚀 Plan' : t === 'work' ? '⚡ Work' : '👁 Review'}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-auto p-4">
            {tab === 'plan' && <PlanTab onInitiate={(trans, typeName) => { setInitiating({ transition: trans, typeName }); setSelectedObject(null); }} />}
            {tab === 'work' && <WorkTab onSelect={(id) => { setSelectedObject(id); setInitiating(null); }} selected={selectedObject} />}
            {tab === 'review' && <ReviewTab onSelect={(id) => { setSelectedObject(id); setInitiating(null); }} selected={selectedObject} />}
          </div>
        </div>

        {/* Right detail panel */}
        <div className="w-[420px] flex flex-col bg-white dark:bg-gray-900/80 border-l border-slate-200 dark:border-gray-800">
          {initiating && (
            <InitiationPanel transition={initiating.transition} typeName={initiating.typeName} onClose={() => setInitiating(null)} />
          )}
          {selectedObject && !initiating && (
            <ObjectDetailPanel objectId={selectedObject} onClose={() => setSelectedObject(null)} />
          )}
          {!selectedObject && !initiating && (
            <div className="flex-1 flex items-center justify-center text-slate-400 dark:text-slate-600 text-sm">
              Select an item to view details
            </div>
          )}
        </div>
      </div>
    </AppLayout>
  );
}

// ── Plan Tab ──────────────────────────────────────────────────────────────────

function PlanTab({ onInitiate }: { onInitiate: (t: Transition, name: string) => void }) {
  const { data: plan, isLoading } = usePlan();
  if (isLoading) return <Spinner />;
  if (!plan?.length) return <Empty message="No initiation actions available for your role" />;

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {plan.map((item, i) => (
        <div key={i} className="card p-4 hover:border-blue-200 dark:border-blue-900 transition-colors cursor-pointer"
          onClick={() => onInitiate(item.initiation_transition as Transition, item.object_type_name)}>
          <div className="text-xl mb-2">🚀</div>
          <div className="font-medium text-slate-700 dark:text-slate-600">{(item.workstep as { name: string }).name}</div>
          <div className="text-xs text-slate-500 dark:text-slate-500 mt-1">{item.object_type_name}</div>
          <div className="text-xs text-slate-400 dark:text-slate-600 mt-0.5">{item.initiation_transition.name}</div>
        </div>
      ))}
    </div>
  );
}

// ── Work Tab ──────────────────────────────────────────────────────────────────

function WorkTab({ onSelect, selected }: { onSelect: (id: string) => void; selected: string | null }) {
  const [assignment, setAssignment] = useState<'mine' | 'unassigned' | 'all'>('mine');
  const { data, isLoading } = useWorkQueue({ assignment });

  return (
    <div>
      <div className="flex gap-2 mb-4 items-center">
        {(['mine', 'unassigned', 'all'] as const).map((a) => (
          <button key={a} onClick={() => setAssignment(a)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${assignment === a ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>
            {a === 'mine' ? '👤 Mine' : a === 'unassigned' ? '🔓 Unassigned' : '📋 All'}
          </button>
        ))}
        <span className="ml-auto text-xs text-slate-500 dark:text-slate-500">{data?.total ?? 0} items</span>
      </div>
      {isLoading ? <Spinner /> : !data?.data.length ? <Empty message="Queue is empty" /> : (
        <div className="space-y-2">
          {data.data.map((obj) => (
            <ObjectRow key={obj.id} obj={obj} selected={selected === obj.id} onClick={() => onSelect(obj.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Review Tab ────────────────────────────────────────────────────────────────

function ReviewTab({ onSelect, selected }: { onSelect: (id: string) => void; selected: string | null }) {
  const { data, isLoading } = useWorkQueue({ assignment: 'all' });
  return (
    <div>
      {isLoading ? <Spinner /> : !data?.data.length ? <Empty message="No objects found" /> : (
        <div className="space-y-2">
          {data.data.map((obj) => (
            <ObjectRow key={obj.id} obj={obj} selected={selected === obj.id} onClick={() => onSelect(obj.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Object Row ────────────────────────────────────────────────────────────────

function ObjectRow({ obj, selected, onClick }: { obj: ObjectInstance; selected: boolean; onClick: () => void }) {
  const title = String(obj.payload.title ?? obj.payload.name ?? obj.payload.subject ?? obj.payload.description ?? obj.object_type_code);
  const subtitle = Object.entries(obj.payload)
    .filter(([k]) => !['title', 'name', 'subject', 'description'].includes(k))
    .slice(0, 2)
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${String(v ?? '').slice(0, 30)}`)
    .join(' · ');

  return (
    <div onClick={onClick}
      className={`card p-3 cursor-pointer transition-colors ${selected ? 'border-blue-300 bg-blue-50/60' : 'hover:border-slate-300'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-xs text-slate-400 dark:text-slate-600 font-mono">{obj.id.slice(0, 8)}…</div>
          <div className="text-sm text-slate-700 dark:text-slate-600 mt-0.5 font-medium truncate">{title}</div>
          {subtitle && <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate">{subtitle}</div>}
        </div>
        <StateBadge state={obj.current_state} isTerminal={obj.is_terminal}
          slaWarning={!!obj.sla_warning_sent_at} slaBreach={!!obj.sla_breached_at} />
      </div>
      <div className="flex items-center gap-3 mt-1.5 text-xs text-slate-400 dark:text-slate-600">
        <span>{obj.object_type_code}</span>
        <span>·</span>
        <span>{formatDistanceToNow(new Date(obj.updated_at))} ago</span>
      </div>
    </div>
  );
}

// ── Object Detail Panel ───────────────────────────────────────────────────────
// This is the core of your question. It shows:
//   1. Snapshot — the current merged payload, rendered with labels from the
//      initiation transition's payload_fields (not raw snake_case keys)
//   2. Actions — each available transition with its own form, pre-populated
//      context from the snapshot so the agent knows what they're acting on
//   3. History — full chronological event log with who, when, what payload

function ObjectDetailPanel({ objectId, onClose }: { objectId: string; onClose: () => void }) {
  const { data: obj, refetch } = useObject(objectId);
  const { data: events } = useObjectEvents(objectId);
  const [activeTransitionKey, setActiveTransitionKey] = useState<string | null>(null);

  if (!obj) return <div className="flex-1 flex items-center justify-center"><Spinner /></div>;

  const activeTransition = obj.available_transitions?.find((t) => t.transition_key === activeTransitionKey);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-start justify-between p-4 border-b border-slate-200 dark:border-gray-800 gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <StateBadge state={obj.current_state} isTerminal={obj.is_terminal}
              slaWarning={!!obj.sla_warning_sent_at} slaBreach={!!obj.sla_breached_at} />
            <span className="text-xs text-slate-500 dark:text-slate-500 font-mono">{obj.id.slice(0, 8)}…</span>
            <span className="text-xs text-slate-400 dark:text-slate-600">seq #{obj.seq}</span>
          </div>
          <div className="text-sm font-medium text-slate-700 dark:text-slate-600 mt-1 truncate">
            {String(obj.payload.title ?? obj.payload.name ?? obj.payload.subject ?? obj.object_type_code)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5">{obj.object_type_code}</div>
        </div>
        <button onClick={onClose} className="text-slate-500 dark:text-slate-500 hover:text-slate-500 shrink-0 text-lg leading-none">✕</button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {/* ── Snapshot: current payload with proper labels ─────────────── */}
        <section className="p-4 border-b border-slate-200 dark:border-gray-800">
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">Current Details</div>
          <SnapshotView payload={obj.payload} fieldDefs={obj.initiation_fields ?? []} />
        </section>

        {/* ── Actions: each transition gets its own form ────────────────── */}
        {!obj.is_terminal && (obj.available_transitions?.length ?? 0) > 0 && (
          <section className="p-4 border-b border-slate-200 dark:border-gray-800">
            <div className="text-xs font-semibold text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">Actions</div>
            <div className="flex flex-wrap gap-2 mb-3">
              {obj.available_transitions.map((t) => (
                <button key={t.transition_key}
                  onClick={() => setActiveTransitionKey(activeTransitionKey === t.transition_key ? null : t.transition_key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                    activeTransitionKey === t.transition_key
                      ? 'border-blue-400 bg-blue-50 text-blue-300'
                      : 'border-slate-300 bg-slate-100 text-slate-500 hover:border-slate-300'
                  }`}>
                  {t.name}
                  {t.payload_fields.length > 0 && (
                    <span className="ml-1 text-slate-500 dark:text-slate-500">({t.payload_fields.length})</span>
                  )}
                </button>
              ))}
            </div>

            {activeTransition && (
              <TransitionForm
                key={activeTransition.transition_key}
                obj={obj}
                transition={activeTransition}
                onComplete={() => { setActiveTransitionKey(null); refetch(); }}
              />
            )}
          </section>
        )}

        {obj.is_terminal && (
          <section className="p-4 border-b border-slate-200 dark:border-gray-800">
            <div className="text-center py-2 text-xs text-slate-400 dark:text-slate-600 bg-slate-100 dark:bg-gray-800/60 rounded-lg">
              ✓ This object is in a terminal state — no further actions available
            </div>
          </section>
        )}

        {/* ── History: full event log ────────────────────────────────────── */}
        <section className="p-4">
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-500 uppercase tracking-wide mb-3">History</div>
          <EventHistory events={events as EventRow[] ?? []} fieldDefs={obj.initiation_fields ?? []} />
        </section>
      </div>
    </div>
  );
}

// ── Snapshot View ─────────────────────────────────────────────────────────────
// Renders the current merged payload using field labels from the initiation
// transition definition. Falls back to humanised key name if no match.

function SnapshotView({
  payload,
  fieldDefs,
}: {
  payload: Record<string, unknown>;
  fieldDefs: Array<{ key: string; label: string; widget: string }>;
}) {
  const labelMap = new Map(fieldDefs.map((f) => [f.key, f]));

  const entries = Object.entries(payload).filter(([, v]) => v !== null && v !== undefined && v !== '');

  if (!entries.length) {
    return <div className="text-xs text-slate-400 dark:text-slate-600 italic">No details recorded</div>;
  }

  return (
    <div className="space-y-2">
      {entries.map(([key, value]) => {
        const fieldDef = labelMap.get(key);
        const label = fieldDef?.label ?? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        const widget = fieldDef?.widget ?? 'text';
        const displayValue = formatFieldValue(value, widget);

        return (
          <div key={key} className="grid grid-cols-[140px_1fr] gap-2 text-sm">
            <span className="text-slate-500 dark:text-slate-500 text-xs pt-0.5 truncate" title={label}>{label}</span>
            <span className="text-slate-600 dark:text-slate-600 break-words text-xs">{displayValue}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Transition Form ───────────────────────────────────────────────────────────
// Renders the action form for a specific transition.
// Critically, it also shows a CONTEXT SUMMARY at the top so the agent can see
// the key fields from the current object (who submitted, amount, etc.)
// before deciding what to do and filling in the action-specific fields (e.g. rejection_notes).

function TransitionForm({
  obj,
  transition,
  onComplete,
}: {
  obj: EnrichedObject;
  transition: EnrichedObject['available_transitions'][0];
  onComplete: () => void;
}) {
  const { register, handleSubmit, setValue, watch, reset, formState: { errors } } = useForm<Record<string, unknown>>();
  const appendEvent = useAppendEvent();
  const [confirming, setConfirming] = useState(false);
  const [pendingData, setPendingData] = useState<Record<string, unknown> | null>(null);

  const doSubmit = async (data: Record<string, unknown>) => {
    if (transition.confirmation_required && !confirming) {
      setPendingData(data);
      setConfirming(true);
      return;
    }
    try {
      await appendEvent.mutateAsync({
        object_type_code: obj.object_type_code,
        transition_key: transition.transition_key,
        object_id: obj.id,
        idempotency_key: uuidv4(),
        payload: data,
      });
      reset();
      setConfirming(false);
      setPendingData(null);
      onComplete();
    } catch {
      // error handled by mutation's onError
    }
  };

  if (confirming && pendingData !== null) {
    return (
      <div className="bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-900 rounded-lg p-4 space-y-3">
        <div className="text-sm font-medium text-yellow-300">
          {transition.confirmation_message ?? `Confirm: ${transition.name}?`}
        </div>
        <div className="flex gap-2">
          <button onClick={() => doSubmit(pendingData)} disabled={appendEvent.isPending}
            className="btn-danger text-sm px-4 py-1.5">
            {appendEvent.isPending ? 'Processing…' : `Yes, ${transition.name}`}
          </button>
          <button onClick={() => { setConfirming(false); setPendingData(null); }} className="btn-secondary text-sm px-4 py-1.5">
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-slate-50 dark:bg-gray-950 rounded-lg p-3 border border-slate-300 dark:border-gray-700 space-y-3">
      {/* Context summary — key snapshot fields the agent needs to see */}
      {obj.initiation_fields.length > 0 && (
        <ContextSummary payload={obj.payload} fieldDefs={obj.initiation_fields} transitionName={transition.name} />
      )}

      {/* The transition's own payload fields */}
      {transition.payload_fields.length > 0 ? (
        <form onSubmit={handleSubmit(doSubmit)} className="space-y-3">
          <FormRenderer
            fields={transition.payload_fields}
            register={register}
            setValue={setValue}
            errors={errors}
            values={watch()}
          />
          <div className="flex gap-2">
            <button type="submit" disabled={appendEvent.isPending} className="btn-primary text-sm px-4 py-1.5 flex-1">
              {appendEvent.isPending ? 'Processing…' : transition.name}
            </button>
            <button type="button" onClick={() => reset()} className="btn-secondary text-sm px-3 py-1.5">
              Clear
            </button>
          </div>
        </form>
      ) : (
        /* No form fields — single-click action */
        <div className="flex gap-2">
          <button
            onClick={() => doSubmit({})}
            disabled={appendEvent.isPending}
            className="btn-primary text-sm px-4 py-1.5 flex-1"
          >
            {appendEvent.isPending ? 'Processing…' : `Confirm: ${transition.name}`}
          </button>
        </div>
      )}
    </div>
  );
}

// ── Context Summary ───────────────────────────────────────────────────────────
// The key piece: shows who submitted, what for, how much — derived from
// initiation_fields so the labels are human-readable, not snake_case.
// Shown above the action form so the agent isn't acting blind.

function ContextSummary({
  payload,
  fieldDefs,
  transitionName,
}: {
  payload: Record<string, unknown>;
  fieldDefs: Array<{ key: string; label: string; widget: string }>;
  transitionName: string;
}) {
  // Show the most important fields — prioritise common patterns
  const priorityKeys = ['title', 'name', 'subject', 'amount', 'total', 'value', 'quantity',
    'description', 'reason', 'requested_by', 'submitter', 'category', 'department', 'date', 'due_date'];

  const labelMap = new Map(fieldDefs.map((f) => [f.key, f]));

  // Pick fields to show in context: priority ones first, then any field with a value
  const contextFields = [
    ...priorityKeys.filter((k) => payload[k] !== undefined && payload[k] !== null && payload[k] !== ''),
    ...fieldDefs.map((f) => f.key).filter((k) => !priorityKeys.includes(k) && payload[k] !== undefined && payload[k] !== null && payload[k] !== ''),
  ].slice(0, 5); // Cap at 5 to avoid overwhelming

  if (!contextFields.length) return null;

  return (
    <div className="bg-white dark:bg-gray-900/90 rounded border border-slate-300 dark:border-gray-700 p-2.5 space-y-1.5">
      <div className="text-xs text-slate-500 dark:text-slate-500 font-medium mb-1.5">Context for "{transitionName}"</div>
      {contextFields.map((key) => {
        const fieldDef = labelMap.get(key);
        const label = fieldDef?.label ?? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        const value = formatFieldValue(payload[key], fieldDef?.widget ?? 'text');
        return (
          <div key={key} className="grid grid-cols-[110px_1fr] gap-1 text-xs">
            <span className="text-slate-500 dark:text-slate-500 truncate">{label}</span>
            <span className="text-slate-600 dark:text-slate-600 truncate font-medium">{value}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Event History ─────────────────────────────────────────────────────────────

type EventRow = {
  id: string; seq: number; transition_key: string;
  actor_name: string; from_state: string | null; to_state: string;
  payload: Record<string, unknown>; applied_at: string;
};

function EventHistory({
  events,
  fieldDefs,
}: {
  events: EventRow[];
  fieldDefs: Array<{ key: string; label: string; widget: string }>;
}) {
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);
  const labelMap = new Map(fieldDefs.map((f) => [f.key, f]));

  if (!events.length) return <div className="text-xs text-slate-400 dark:text-slate-600 italic">No history yet</div>;

  return (
    <div className="space-y-2">
      {events.map((ev) => {
        const payloadEntries = Object.entries(ev.payload ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== '');
        const isExpanded = expandedSeq === ev.seq;

        return (
          <div key={ev.id} className="border border-slate-200 dark:border-gray-800 rounded-lg overflow-hidden">
            <button
              className="w-full text-left px-3 py-2 hover:bg-slate-100 dark:bg-gray-800/60 transition-colors"
              onClick={() => setExpandedSeq(isExpanded ? null : ev.seq)}
            >
              <div className="flex items-center gap-2">
                <span className="text-slate-400 dark:text-slate-600 text-xs w-5 shrink-0">#{ev.seq}</span>
                <span className="text-slate-600 dark:text-slate-600 text-xs font-medium flex-1">
                  {ev.transition_key.replace(/_/g, ' ')}
                </span>
                <span className="text-xs">
                  {ev.from_state && <><span className="text-slate-500 dark:text-slate-500">{ev.from_state}</span><span className="text-slate-400 dark:text-slate-600 mx-1">→</span></>}
                  <span className="text-green-600 dark:text-green-400">{ev.to_state}</span>
                </span>
                {payloadEntries.length > 0 && (
                  <span className="text-slate-400 dark:text-slate-600 text-xs">{isExpanded ? '▲' : '▼'}</span>
                )}
              </div>
              <div className="flex items-center gap-2 mt-0.5 ml-5">
                <span className="text-blue-600 dark:text-blue-400 text-xs">{ev.actor_name}</span>
                <span className="text-slate-400 dark:text-slate-600 text-xs">{formatDistanceToNow(new Date(ev.applied_at))} ago</span>
              </div>
            </button>

            {isExpanded && payloadEntries.length > 0 && (
              <div className="px-3 pb-3 pt-1 border-t border-slate-200 dark:border-gray-800 space-y-1.5 bg-slate-50 dark:bg-gray-950/80">
                {payloadEntries.map(([key, value]) => {
                  const fieldDef = labelMap.get(key);
                  const label = fieldDef?.label ?? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
                  return (
                    <div key={key} className="grid grid-cols-[120px_1fr] gap-2 text-xs">
                      <span className="text-slate-500 dark:text-slate-500">{label}</span>
                      <span className="text-slate-600 dark:text-slate-600 break-words">{formatFieldValue(value, fieldDef?.widget ?? 'text')}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Initiation Panel ──────────────────────────────────────────────────────────

function InitiationPanel({ transition, typeName, onClose }: { transition: Transition; typeName: string; onClose: () => void }) {
  const { register, handleSubmit, setValue, watch, formState: { errors } } = useForm<Record<string, unknown>>();
  const appendEvent = useAppendEvent();

  const onSubmit = async (data: Record<string, unknown>) => {
    await appendEvent.mutateAsync({
      object_type_code: transition.object_type_code,
      transition_key: transition.transition_key,
      idempotency_key: uuidv4(),
      payload: data,
    });
    onClose();
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-gray-800">
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-500">{typeName}</div>
          <div className="font-medium text-slate-700 dark:text-slate-600">{transition.name}</div>
        </div>
        <button onClick={onClose} className="text-slate-500 dark:text-slate-500 hover:text-slate-500 text-lg">✕</button>
      </div>
      <div className="flex-1 overflow-auto p-4">
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <FormRenderer
            fields={transition.payload_fields}
            register={register}
            setValue={setValue}
            errors={errors}
            values={watch()}
          />
          <button type="submit" disabled={appendEvent.isPending} className="btn-primary w-full mt-4">
            {appendEvent.isPending ? 'Submitting…' : transition.name}
          </button>
        </form>
      </div>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatFieldValue(value: unknown, widget: string): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.join(', ');
  if (widget === 'currency') {
    const n = Number(value);
    return isNaN(n) ? String(value) : n.toLocaleString('en-GB', { style: 'currency', currency: 'GBP' });
  }
  if (widget === 'date' && typeof value === 'string') {
    try { return new Date(value).toLocaleDateString(); } catch { return String(value); }
  }
  if (widget === 'datetime' && typeof value === 'string') {
    try { return new Date(value).toLocaleString(); } catch { return String(value); }
  }
  return String(value);
}

function Spinner() {
  return <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" /></div>;
}

function Empty({ message }: { message: string }) {
  return <div className="text-center py-12 text-slate-400 dark:text-slate-600 text-sm">{message}</div>;
}


