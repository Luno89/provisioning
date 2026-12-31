import type { DesignChoice, DesignOption, DesignVersion, ProjectDesign } from '../api/designs'
import { storyRoom } from './project-place'

export const newestOf = (option: DesignOption): DesignVersion => option.versions.at(-1)!

export const optionOf = (design: ProjectDesign, optionId: string): DesignOption => design.options.find((option) => option.id === optionId)!

export const choiceAt = (design: ProjectDesign, optionId: string): DesignChoice => ({ optionId, version: newestOf(optionOf(design, optionId)).number })

export const designAt = (design: ProjectDesign): string => design.updatedAt

export const byWhom = (by: string): string => (by === 'You' ? 'you' : by)

export function standsSaid(design: ProjectDesign): string {
  if (design.stands === 'set-aside') return 'Its story is over, so nothing is built to it'
  if (design.approval) return `Design approved by ${byWhom(design.approval.by)}`
  return design.options.length > 1 ? 'Design to choose' : 'Design waits for a yes'
}

export const designsIn = (designs: readonly ProjectDesign[], room: string): ProjectDesign[] =>
  designs.filter((design) => design.room === room || (design.story !== undefined && storyRoom(design.story.id) === room))

export function storyMarks(designs: readonly ProjectDesign[]): ReadonlyMap<string, 'waiting' | 'approved'> {
  const marks = new Map<string, 'waiting' | 'approved'>()
  for (const { story, stands } of designs) if (story && stands !== 'set-aside' && marks.get(story.id) !== 'approved') marks.set(story.id, stands)
  return marks
}
