import { useShellStore } from '../features/platform';

export default function SignedIn({ onSignOut }: { onSignOut: () => void }) {
  const email = useShellStore((s) => s.user?.email);
  return (
    <div role="group" aria-label="Signed in" className="flex items-center gap-2 px-2 py-1.5 text-xs text-slate-400">
      {email && <span aria-hidden="true" className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-full bg-[var(--bark-600)] text-[11px] font-bold uppercase text-white">{email.slice(0, 1)}</span>}
      {email && <span className="min-w-0 flex-1 truncate" title={email}>{email}</span>}
      <button type="button" onClick={onSignOut} className="flex-none cursor-pointer text-[#bfe38a] underline underline-offset-2 hover:text-white">Sign out</button>
    </div>
  );
}
