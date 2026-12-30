import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { localAgentKeys, setHiddenFolders, type LocalAgentDevice } from '../api';
import { errorMessage } from '../../../api/client';

function Places({ title, places }: { title: string; places: readonly string[] }) {
  const id = useId();
  return (
    <div>
      <div id={id} className="text-[11px] text-slate-400">{title}</div>
      <ul aria-labelledby={id} className="text-[10px] font-mono text-slate-500 max-h-40 overflow-y-auto">
        {places.map((place) => <li key={place} className="break-all">{place}</li>)}
      </ul>
    </div>
  );
}

function HiddenByPerson({ device }: { device: LocalAgentDevice }) {
  const qc = useQueryClient();
  const id = useId();
  const [folder, setFolder] = useState('');
  const keep = useMutation({
    mutationFn: (folders: string[]) => setHiddenFolders(device.id, folders),
    onSuccess: () => qc.invalidateQueries({ queryKey: localAgentKeys.list() }),
  });
  const wanted = folder.trim();
  return (
    <div>
      <div id={id} className="text-[11px] text-slate-400">Folders you hid</div>
      {device.hiddenFolders.length > 0 && (
        <ul aria-labelledby={id} className="text-[10px] font-mono text-slate-300">
          {device.hiddenFolders.map((hidden) => (
            <li key={hidden} className="flex items-center gap-2">
              <span className="break-all">{hidden}</span>
              <button
                aria-label={`Stop hiding ${hidden}`}
                onClick={() => keep.mutate(device.hiddenFolders.filter((one) => one !== hidden))}
                disabled={keep.isPending}
                className="text-slate-600 hover:text-red-400 transition-colors"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2 mt-1">
        <input
          aria-label="Folder to hide"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          placeholder="e.g. ~/clients"
          className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
        />
        <button
          onClick={() => keep.mutate([...device.hiddenFolders, wanted], { onSuccess: () => setFolder('') })}
          disabled={keep.isPending || !wanted}
          className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-500 text-white text-[11px] font-bold transition-colors"
        >
          Hide it
        </button>
      </div>
      <p className="text-[11px] text-slate-500 mt-1">A change takes effect the next time an agent or command starts. Nothing is started in a folder you hid.</p>
      {keep.isError && <p role="alert" className="text-[11px] text-red-400">{errorMessage(keep.error) || 'Could not keep that.'}</p>}
    </div>
  );
}

export default function MachineReach({ device }: { device: LocalAgentDevice }) {
  const [open, setOpen] = useState(false);
  const reach = device.agentsReach;
  return (
    <div className="mt-3 pl-6">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1">
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />} What agents reach in your home
      </button>
      {open && (
        <div className="mt-2 space-y-3">
          {reach ? (
            <>
              <p className="text-[11px] text-slate-400">
                Coding agents and Koala's commands on {device.name} can read your home folder except the places hidden here, and write only in the folder they work in, an agent's own sign-in folder and your build caches.
              </p>
              <p className="text-[11px] text-amber-300/90">
                A secret kept anywhere else can be read, such as a token in a shell startup file or in another project. Hide the folder that holds it, or move it.
              </p>
              <Places title="Hidden" places={reach.hidden} />
              {reach.writable.length > 0 ? <Places title="Writable" places={reach.writable} /> : <p className="text-[11px] text-slate-500">There are no build caches here to write in.</p>}
            </>
          ) : (
            <p className="text-[11px] text-slate-500">{device.name} has not said yet what it hides and what may be written there.</p>
          )}
          <HiddenByPerson device={device} />
        </div>
      )}
    </div>
  );
}
