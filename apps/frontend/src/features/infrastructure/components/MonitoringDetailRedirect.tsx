import { Navigate, useParams } from '@tanstack/react-router'

export default function MonitoringDetailRedirect() {
  const { kind, id } = useParams({ strict: false }) as { kind: string; id: string }
  if (kind === 'app') return <Navigate to="/apps/$id" params={{ id }} replace />
  if (kind === 'cluster') return <Navigate to="/machines/$id/$tab" params={{ id, tab: 'details' }} replace />
  return <Navigate to="/infrastructure" replace />
}
