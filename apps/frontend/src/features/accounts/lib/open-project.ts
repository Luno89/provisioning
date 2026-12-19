import { INSTANCE_GO_URL } from '../../instances'

export const openProjectUrl = (projectId: string): string => `${INSTANCE_GO_URL}?project=${encodeURIComponent(projectId)}`
