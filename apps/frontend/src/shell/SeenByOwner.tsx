import { useCan } from '../features/platform';

export default function SeenByOwner() {
  if (useCan()('use')) return null;
  return <p className="px-3 text-[11px] text-slate-500">This Koala&apos;s owner sees when, and from which device and address, you sign in here. Each sign-in stays visible to them for a year, also after you leave.</p>;
}
