import { useQuery } from '@tanstack/react-query';
import { HardDrive, Loader2, Trash2 } from 'lucide-react';
import { listMachineModels, localAgentKeys, type LocalAgentDevice } from '../api';
import { bytes } from '../../monitoring';
import { unreadOf } from '../../../shared/lib/unread';
import ReadFailed from '../../../shared/components/ReadFailed';
import { keptModelKey, useModelRemoval } from '../hooks/useModelRemoval';
import { engineOfCache } from '../lib/model-engine';
import { ModelRemovalAsked } from './ModelRemovalAsked';

export default function MachineModels({ device }: { device: LocalAgentDevice }) {
  const removal = useModelRemoval(device.id);

  const modelsQuery = useQuery({
    queryKey: localAgentKeys.models(device.id),
    queryFn: () => listMachineModels(device.id),
    enabled: device.online,
  });

  const unread = unreadOf({ [`downloaded models on ${device.name}`]: modelsQuery });
  const data = modelsQuery.data;
  const models = data?.models ?? [];

  return (
    <div>
      {device.online && data && models.length > 0 && (
        <div className="mb-1 flex items-center gap-1.5 font-mono text-[11px] text-slate-400"><HardDrive size={11} /> {bytes(data.totalBytes)} total</div>
      )}

      {!device.online && (
        <p className="text-[11px] text-slate-500">
          Offline — connect this machine to inspect or remove downloaded models.
        </p>
      )}

      {device.online && modelsQuery.isPending && (
        <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
          <Loader2 className="animate-spin" size={11} /> Checking model cache…
        </p>
      )}

      {device.online && unread && <ReadFailed unread={unread} />}

      {device.online && data && models.length === 0 && (
        <p className="text-[11px] text-slate-500">No downloaded models on this machine.</p>
      )}

      {removal.failed && (
        <p role="alert" className="text-[11px] text-red-400 mt-1">
          {removal.failed}
        </p>
      )}

      {device.online && models.length > 0 && (
        <ul>
          {models.map((model) => {
            const inUse = model.usedBy.length > 0;
            const usageNames = model.usedBy.map((u) => u.name).join(', ');
            const disabledReason = inUse
              ? `In use by ${usageNames}; destroy ${model.usedBy.length === 1 ? 'that app' : 'those apps'} first`
              : undefined;
            return (
              <li key={keptModelKey(model)} className="py-2 border-t border-slate-700/40 first:border-t-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono text-slate-200">{model.folder}</span>
                  <span title={model.cache} className="text-[10px] font-mono text-slate-500 bg-slate-800/80 border border-slate-700/60 px-1.5 py-0.5 rounded">{engineOfCache(model.cache)}</span>
                  <span className="text-[11px] font-mono text-slate-300">{bytes(model.sizeBytes)}</span>
                  {!model.complete && (
                    <span className="text-[10px] font-mono text-amber-400 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded">
                      partial
                    </span>
                  )}
                  <span className="flex-1" />
                  <button
                    type="button"
                    aria-label={`Remove ${model.folder}`}
                    title={disabledReason ?? `Remove ${model.folder} from ${device.name}`}
                    disabled={inUse || removal.pending}
                    onClick={() => removal.ask(model)}
                    className="px-2 py-1 rounded-lg text-[11px] text-slate-400 hover:text-red-400 hover:bg-red-500/10 disabled:text-slate-600 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors flex items-center gap-1"
                  >
                    <Trash2 size={12} /> Remove
                  </button>
                </div>
                {inUse && (
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    In use by {usageNames} — destroy {model.usedBy.length === 1 ? 'it' : 'them'} first to remove
                  </div>
                )}
                <div className="mt-2 empty:hidden"><ModelRemovalAsked device={device} model={model} removal={removal} /></div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
