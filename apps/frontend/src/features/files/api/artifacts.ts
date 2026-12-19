import { API_BASE } from '../../../api/client'
import { apiPath } from '../../../api/path'

export const artifactUrl = (id: string): string => API_BASE + apiPath`/artifacts/${id}`

export const withArtifactAddresses = (text: string): string => text.replace(/\(\/api\/artifacts\//g, `(${API_BASE}/artifacts/`)
