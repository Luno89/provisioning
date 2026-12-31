import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { unreadOf, type Unread } from '../../../shared/lib/unread'
import { approveDesign, changeDesign, designKeys, getDesignPages, getDesigns, takeDesignBack, type DesignChoice, type DesignPageShown, type PageChanged, type ProjectDesign } from '../api/designs'

const NONE: ProjectDesign[] = []

export function useProjectDesigns(projectId: string | undefined): { designs: ProjectDesign[]; unread: Unread | undefined } {
  const query = useQuery({ queryKey: designKeys.of(projectId ?? ''), queryFn: () => getDesigns(projectId!), enabled: projectId !== undefined })
  return { designs: query.data ?? NONE, unread: unreadOf({ designs: query }) }
}

export function useDesignPages(projectId: string, designId: string, choice: DesignChoice): { pages: DesignPageShown[] | undefined; reading: boolean; unread: Unread | undefined } {
  const query = useQuery({ queryKey: designKeys.pages(projectId, designId, choice), queryFn: () => getDesignPages(projectId, designId, choice), staleTime: Infinity })
  return { pages: query.data, reading: query.isPending, unread: unreadOf({ 'pages of this design': query }) }
}

export interface Changing {
  save: (choice: DesignChoice, pages: PageChanged[]) => void
  busy: boolean
  problem: string | undefined
}

export function useDesignChange(projectId: string, designId: string, onSaved: () => void): Changing {
  const client = useQueryClient()
  const saving = useMutation({
    mutationFn: ({ choice, pages }: { choice: DesignChoice; pages: PageChanged[] }) => changeDesign(projectId, designId, choice, pages),
    onSuccess: onSaved,
    onSettled: () => client.invalidateQueries({ queryKey: designKeys.of(projectId) }),
  })
  return {
    save: (choice, pages) => { saving.mutate({ choice, pages }) },
    busy: saving.isPending,
    problem: saving.error ? errorMessage(saving.error) : undefined,
  }
}

export interface Deciding {
  approve: (choice: DesignChoice) => void
  takeBack: () => void
  busy: boolean
  problem: string | undefined
}

export function useDesignDecision(projectId: string, designId: string): Deciding {
  const client = useQueryClient()
  const onSettled = () => client.invalidateQueries({ queryKey: designKeys.of(projectId) })
  const approving = useMutation({ mutationFn: (choice: DesignChoice) => approveDesign(projectId, designId, choice), onSettled })
  const takingBack = useMutation({ mutationFn: () => takeDesignBack(projectId, designId), onSettled })
  const failed = approving.error ?? takingBack.error
  return {
    approve: (choice) => { takingBack.reset(); approving.mutate(choice) },
    takeBack: () => { approving.reset(); takingBack.mutate() },
    busy: approving.isPending || takingBack.isPending,
    problem: failed ? errorMessage(failed) : undefined,
  }
}
