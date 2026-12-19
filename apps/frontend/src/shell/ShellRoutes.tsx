import { Navigate } from '@tanstack/react-router';
import { VpsCatalog } from '../features/infrastructure';
import { Projects } from '../features/projects';
import { useShellContext } from '../features/infrastructure';
import { useCan } from '../features/platform';

export function LandingRoute() {
  const uses = useCan()('use');
  return <Navigate to={uses ? '/chat' : '/projects'} replace />;
}

export function VpsCatalogRoute() {
  return <VpsCatalog />;
}

export function ProjectsRoute() {
  const ctx = useShellContext();
  return (
    <Projects
      clusters={ctx?.clusters ?? []}
    />
  );
}
