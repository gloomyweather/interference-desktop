export function ParameterLabel({ label, onReset }: { label: string, onReset: () => void }) {
  return (
    <button type="button" title="Double-click to reset" aria-label={`Reset ${label}`}
      onDoubleClick={onReset}
      onClick={event => { if (!event.detail) onReset() }}>{label}</button>
  )
}
