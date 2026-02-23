interface Props { state: string; isTerminal?: boolean; slaWarning?: boolean; slaBreach?: boolean; }

const STATE_COLORS: Record<string, string> = {
  pending: 'badge-yellow', draft: 'badge-gray', submitted: 'badge-blue',
  approved: 'badge-green', rejected: 'badge-red', active: 'badge-green',
  closed: 'badge-gray', completed: 'badge-green', cancelled: 'badge-gray',
  open: 'badge-blue', in_progress: 'badge-blue', resolved: 'badge-green',
};

export default function StateBadge({ state, isTerminal, slaWarning, slaBreach }: Props) {
  const color = slaBreach ? 'badge-red' : slaWarning ? 'badge-yellow' : isTerminal ? 'badge-gray' : (STATE_COLORS[state.toLowerCase()] ?? 'badge-gray');
  return (
    <span className={`badge ${color}`}>
      {slaBreach ? '🔴 ' : slaWarning ? '⚠️ ' : ''}{state.replace(/_/g, ' ')}
    </span>
  );
}
