import { KoalaSpot } from './Koala.js';

export function KoalaLoading({
  label = 'Loading…',
  size = 56,
}: {
  label?: string;
  size?: number;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-3 py-16 text-center"
    >
      <KoalaSpot size={size} mood="thinking" className="koala-bob" />
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  );
}

export default KoalaLoading;
