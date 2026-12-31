import { useQuery } from '@tanstack/react-query';
import { projectsOnPlace } from '../features/platform';
import ReadFailed from '../shared/components/ReadFailed';
import { unreadOf } from '../shared/lib/unread';

export default function ProjectsOn() {
  const projectsOn = useQuery({ queryKey: ['auth', 'projects-on'], queryFn: projectsOnPlace, staleTime: Infinity });
  const unread = unreadOf({ 'place of the projects you are on': projectsOn });
  return (
    <>
      {unread && <ReadFailed unread={unread} className="px-3 py-1 text-xs" />}
      {projectsOn.data && (
        <a href={projectsOn.data} className="block px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100">Everything shared with you</a>
      )}
    </>
  );
}
