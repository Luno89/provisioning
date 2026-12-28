import { Navigate, useParams } from '@tanstack/react-router'

export default function MonitoringDetailRedirect() {
  const { kind, id } = useParams({ strict: false }) as { kind: string; id: string }
  if (kind === 'app') return <Navigate to="/apps/$id" params={{ id }} replace />
  return <Navigate to="/infrastructure/$kind/$id" params={{ kind, id }} replace />
}
