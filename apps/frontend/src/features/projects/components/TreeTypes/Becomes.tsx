import { useQuery } from '@tanstack/react-query';
import { getTreeTypeDescription, groveKeys } from '../../api/grove.js';
import { errorMessage, isMissing } from '../../../../api/client.js';
import { nothingRead, unreadOf } from '../../../../shared/lib/unread.js';
import ReadFailed from '../../../../shared/components/ReadFailed.js';

export function Becomes({ typeId }: { typeId: string }) {
  const described = useQuery({ queryKey: groveKeys.treeTypeDescription(typeId), queryFn: () => getTreeTypeDescription(typeId) });
  if (described.isLoading) return <p className="text-xs text-slate-500">Putting it together…</p>;
  if (described.isError && isMissing(described.error)) return <p className="text-xs text-rose-400">{errorMessage(described.error)}</p>;
  const unread = unreadOf({ 'description of this tree type': described });
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      {!nothingRead(unread) && <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-slate-300">{described.data}</pre>}
    </>
  );
}

export default Becomes;
