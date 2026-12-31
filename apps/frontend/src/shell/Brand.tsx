import { Koala } from '../shared/components/Koala';

export default function Brand({ size }: { size: number }) {
  return (
    <>
      <Koala size={size} mood="idle" />
      <h1 className="text-base font-bold leading-none tracking-tight text-slate-100">Koala</h1>
    </>
  );
}
