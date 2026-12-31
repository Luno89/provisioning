import { useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Bot, FolderTree, GitBranch, KeyRound, Network, Rocket } from 'lucide-react';
import { listTreeTypes, groveKeys } from '../../api/grove.js';
import { unreadOf } from '../../../../shared/lib/unread.js';
import { Explorer, FileHeader, type ExplorerGroup } from '../../../engine';
import { groupTreeTypes } from '../../../engine';
import { TreeTypeEditor, type TreeTypeSection } from './TreeTypeEditor.js';
import { Becomes } from './Becomes.js';
import type { TreeType } from './shared.js';

const FILES: readonly { id: Exclude<TreeTypeSection, 'overview'>; title: string; icon: typeof Bot; says: string }[] = [
  { id: 'grown-by', title: 'Grown by', icon: Bot, says: 'The agent whose procedure grows a tree of this type, start to finish.' },
  { id: 'scaffold', title: 'Scaffold', icon: FolderTree, says: 'Starter files rendered into a fresh repository when a tree of this type is created.' },
  { id: 'bindings', title: 'Depends on', icon: Network, says: 'The services the app needs, what its workspaces may reach, and the plain values every leaf runs with.' },
  { id: 'secrets', title: 'Secrets', icon: KeyRound, says: 'What the app needs from the project\'s vault, and where each value comes from.' },
  { id: 'release', title: 'Release', icon: Rocket, says: 'How a build of a project of this type becomes its running app.' },
  { id: 'becomes', title: 'What it becomes', icon: BookOpen, says: 'Put together from what runs a tree of this type, and what the planner reads before it plans one. Change it by changing those parts.' },
];

const isSection = (value: string | undefined): value is TreeTypeSection => value === 'overview' || FILES.some((file) => file.id === value);

export function TreeTypes() {
  const { typeId, part } = useParams({ strict: false }) as { typeId?: string; part?: string };
  const navigate = useNavigate();
  const [creating, setCreating] = useState<string>();
  const typesRead = useQuery<TreeType[]>({ queryKey: groveKeys.treeTypes(), queryFn: listTreeTypes });
  const types = typesRead.data ?? [];

  const type = types.find((one) => one.id === typeId);
  const section: TreeTypeSection | undefined = part === undefined ? (typeId ? 'overview' : undefined) : isSection(part) ? part : undefined;

  const groups: ExplorerGroup[] = groupTreeTypes(types).map((group) => ({
    id: group.id,
    title: group.title,
    items: group.items.map((one) => ({
      id: one.id,
      label: one.label,
      mine: Boolean(one.ownerId),
      icon: GitBranch,
      link: { to: '/agents/project-types/$typeId', params: { typeId: one.id } },
      files: FILES.map((file) => ({ id: file.id, title: file.title, icon: file.icon, link: { to: '/agents/project-types/$typeId/$part', params: { typeId: one.id, part: file.id } } })),
    })),
  }));

  const path = [
    { label: 'Project types', link: { to: '/agents/project-types' } },
    ...(creating !== undefined ? [{ label: 'New project type' }] : []),
    ...(creating === undefined && type ? [{ label: type.label, link: { to: '/agents/project-types/$typeId', params: { typeId: type.id } } }] : []),
    ...(creating === undefined && type && section && section !== 'overview' ? [{ label: FILES.find((file) => file.id === section)?.title ?? section }] : []),
  ];
  const file = FILES.find((one) => one.id === section);

  return (
    <Explorer
      title="Project types"
      groups={groups}
      selected={typeId ? { item: typeId, file: section === 'overview' ? undefined : section } : undefined}
      path={path}
      onNew={(label) => setCreating(label)}
      newPlaceholder="New project type's name, then Enter"
      loading={typesRead.isLoading}
      unread={unreadOf({ 'project types': typesRead })}
    >
      {creating !== undefined ? (
        <TreeTypeEditor
          key={`new-${creating}`}
          type={undefined}
          initialLabel={creating}
          types={types}
          onSaved={(saved) => { setCreating(undefined); void navigate({ to: '/agents/project-types/$typeId', params: { typeId: saved.id } }); }}
        />
      ) : !typeId ? (
        <div className="max-w-xl space-y-2 pt-10 text-sm text-slate-400">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-200"><GitBranch size={20} className="text-[var(--leaf)]" /> Project types</h2>
          <p>What a project of a given type starts from: its language, what done means, starter files and the services it binds to. The ones on the left are grouped by what they make — something that runs, or a document or artefact.</p>
        </div>
      ) : !typesRead.data ? null : !type ? (
        <p className="text-sm text-slate-400">There is no project type called “{typeId}”.</p>
      ) : !section ? (
        <p className="text-sm text-slate-400">{type.label} has no part called “{part}”.</p>
      ) : (
        <div>
          {file && <FileHeader title={file.title} says={file.says} />}
          {section === 'becomes' ? <Becomes typeId={type.id} /> : <TreeTypeEditor key={`${type.id}-${section}`} type={type} types={types} only={section} />}
        </div>
      )}
    </Explorer>
  );
}

export default TreeTypes;
