import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HardDrive, Loader2, Trash2 } from 'lucide-react';
import {
  listMachineModels, localAgentKeys, removeMachineModel,
  type LocalAgentDevice, type MachineDownloadedModel,
} from '../api';
import { bytes } from '../../monitoring';
import { errorMessage } from '../../../api/client';
import ConfirmDelete from '../../../shared/components/ConfirmDelete';
import { unreadOf } from '../../../shared/lib/unread';
import ReadFailed from '../../../shared/components/ReadFailed';

const modelKey = (model: Pick<MachineDownloadedModel, 'cache' | 'folder'>): string => `${model.cache}/${model.folder}`;

export default function MachineModels({ device }: { device: LocalAgentDevice }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const modelsQuery = useQuery({
    queryKey: localAgentKeys.models(device.id),
    queryFn: () => listMachineModels(device.id),
    enabled: device.online,
  });

  const remove = useMutation({
    mutationFn: ({ cache, folder }: { cache: string; folder: string }) => removeMachineModel(device.id, cache, folder),
    onSuccess: () => {
      setConfirming(null);
      setRemoveError(null);
      return qc.invalidateQueries({ queryKey: localAgentKeys.models(device.id) });
    },
    onError: (err) => {
      setConfirming(null);
      setRemoveError(errorMessage(err) || 'Could not remove the model.');
    },
  });

  const unread = unreadOf({ [`downloaded models on ${device.name}`]: modelsQuery });
  const data = modelsQuery.data;
  const models = data?.models ?? [];

  return (
    <div className="mt-3 pl-6">
      <div className="flex items-center gap-2 mb-1">
        <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 flex items-center gap-1">
          <HardDrive size={11} /> Downloaded models
        </span>
        {device.online && data && models.length > 0 && (
          <span className="text-[10px] font-mono text-slate-400">{bytes(data.totalBytes)} total</span>
        )}
      </div>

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

      {removeError && (
        <p role="alert" className="text-[11px] text-red-400 mt-1">
          {removeError}
        </p>
      )}

      {device.online && models.length > 0 && (
        <ul>
          {models.map((model) => {
            const key = modelKey(model);
            const inUse = model.usedBy.length > 0;
            const usageNames = model.usedBy.map((u) => u.name).join(', ');
            const disabledReason = inUse
              ? `In use by ${usageNames}; destroy ${model.usedBy.length === 1 ? 'that app' : 'those apps'} first`
              : undefined;
            return (
              <li key={key} className="py-2 border-t border-slate-700/40 first:border-t-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono text-slate-200">{model.folder}</span>
                  <span className="text-[10px] font-mono text-slate-500 bg-slate-800/80 border border-slate-700/60 px-1.5 py-0.5 rounded">{model.cache}</span>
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
                    disabled={inUse || remove.isPending}
                    onClick={() => { setRemoveError(null); setConfirming(key); }}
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
                {confirming === key && (
                  <div className="mt-2">
                    <ConfirmDelete
                      prompt={`Remove ${model.folder} (${bytes(model.sizeBytes)}) from ${device.name}'s ${model.cache}? If you deploy this model again later, Koala will download it again.`}
                      confirmLabel="Remove model"
                      pending={remove.isPending}
                      onConfirm={() => remove.mutate({ cache: model.cache, folder: model.folder })}
                      onCancel={() => setConfirming(null)}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
