import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../../api/client'
import { Button } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import { PageHeader } from '../../../../shared/components/PageHeader'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { unreadOf } from '../../../../shared/lib/unread'
import { askKoalaIn } from '../../../engine'
import { askAlone, createTree, groveKeys, listTreeTypes } from '../../api/grove'
import { WITHOUT_A_PROJECT } from '../../lib/alone-work'
import { inviteToProject } from '../../api/people'
import { getProjectRooms } from '../../api/project-channel'
import { createProject } from '../../api/projects'
import type { TreeType } from '../../types/grove'
import { Becomes } from '../TreeTypes/Becomes'
import { ExistingSource } from './ExistingSource'
import { existingSourcePayload } from './existing-source'

interface Cluster {
  id: string
  name: string
}

const EXISTING = 'existing'

interface Part { ok: boolean; text: string }
interface Made { place: string; parts: Part[] }
interface Asked { name: string; emails: string[]; message: string; form: FormData }

const label = 'mb-1 block text-xs font-semibold text-slate-300'
const input = 'w-full rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-3 py-2 text-sm text-slate-100 focus:border-[var(--leaf)] focus:outline-none'
const kindButton = (on: boolean) => `rounded-lg border px-4 py-3 text-left cursor-pointer ${on ? 'border-[var(--leaf)] bg-[var(--leaf-stem)]/20' : 'border-[var(--bark-600)] hover:bg-[var(--bark-700)]'}`

const addressesIn = (text: string): string[] => text.split(/[\s,;]+/).map((entry) => entry.trim()).filter(Boolean)
const notAnAddress = (emails: readonly string[]): string | undefined => emails.find((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))

async function partsAfter(projectId: string, asked: Asked): Promise<Part[]> {
  const parts: Part[] = []
  for (const email of asked.emails) {
    try {
      await inviteToProject(projectId, email)
      parts.push({ ok: true, text: `${email} was invited.` })
    } catch (err) {
      parts.push({ ok: false, text: `${email} was not invited: ${errorMessage(err)}` })
    }
  }
  if (asked.message) {
    try {
      const rooms = await getProjectRooms(projectId)
      await askKoalaIn(rooms.general.id, asked.message)
    } catch (err) {
      parts.push({ ok: false, text: `Koala was not asked your first message in # general: ${errorMessage(err)}` })
    }
  }
  return parts
}

export function NewProject({ clusters, onOpen, onBack }: {
  clusters: Cluster[]
  onOpen: (id: string) => void
  onBack: () => void
}) {
  const client = useQueryClient()
  const [name, setName] = useState('')
  const [kind, setKind] = useState('')
  const [pickedVersion, setPickedVersion] = useState<string | undefined>()
  const [alone, setAlone] = useState(false)
  const [people, setPeople] = useState('')
  const [message, setMessage] = useState('')
  const [refused, setRefused] = useState<string | undefined>()
  const [made, setMade] = useState<Made | undefined>()

  const typesRead = useQuery<TreeType[]>({ queryKey: groveKeys.treeTypes(), queryFn: listTreeTypes, staleTime: Infinity })
  const types = typesRead.data ?? []
  const typesUnread = unreadOf({ 'tree types': typesRead })
  const chosen = types.find((type) => type.id === kind)
  const version = chosen?.versions ? pickedVersion ?? chosen.versions.default : undefined
  const answers = chosen?.produces === 'artefact'
  const justMe = answers && alone

  const make = useMutation({
    mutationFn: async (asked: Asked): Promise<Made> => {
      if (kind === EXISTING) {
        const project = await createProject(existingSourcePayload(asked.form, asked.name))
        return { place: project.id, parts: [{ ok: true, text: `${asked.name} was made.` }, ...await partsAfter(project.id, asked)] }
      }
      if (justMe) {
        const begun = await askAlone({ question: asked.message, type: kind, ...(version ? { version } : {}) })
        return { place: begun.id, parts: [] }
      }
      const tree = await createTree<{ id: string; projectIds?: string[] }>({
        name: asked.name,
        type: kind,
        goal: asked.message,
        ...(version ? { version } : {}),
        asProject: true,
      })
      const projectId = tree.projectIds?.[0]
      if (!projectId) throw new Error(`${asked.name} was started as a plan, but Koala gave it no project, so nobody was invited and nothing was asked. It is listed under ${WITHOUT_A_PROJECT}.`)
      return { place: projectId, parts: [{ ok: true, text: `${asked.name} was made.` }, ...await partsAfter(projectId, asked)] }
    },
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ['trees'] })
      void client.invalidateQueries({ queryKey: ['projects'] })
      if (result.parts.every((part) => part.ok)) onOpen(result.place)
      else setMade(result)
    },
  })

  const back = { label: 'Projects', onBack }

  if (made) {
    return (
      <div className="mx-auto w-full max-w-[760px]">
        <PageHeader title="New project" about="The project is made; part of what you asked for with it did not happen." back={back} />
        <Card needs>
          <div data-testid="project-made">
            <ul className="space-y-1.5 text-sm">
              {made.parts.map((part) => <li key={part.text} className={part.ok ? 'text-slate-300' : 'text-rose-300'}>{part.text}</li>)}
            </ul>
            <div className="mt-4"><Button look="primary" onClick={() => onOpen(made.place)}>Open the project</Button></div>
          </div>
        </Card>
      </div>
    )
  }

  const problem = refused ?? (make.isError ? errorMessage(make.error) : undefined)

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <PageHeader title="New project" about="A project is a plan, its talk with Koala and the people you bring in." back={back} />
      <Card>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            const emails = justMe ? [] : addressesIn(people)
            const wrong = notAnAddress(emails)
            setRefused(wrong ? `${wrong} is not an email address.` : undefined)
            if (wrong) return
            make.mutate({ name: name.trim(), emails, message: message.trim(), form: new FormData(event.currentTarget) })
          }}
        >
          {!justMe && (
            <div>
              <label className={label} htmlFor="new-project-name">Name</label>
              <input id="new-project-name" aria-label="Project name" required autoFocus value={name} onChange={(event) => setName(event.target.value)} className={input} />
            </div>
          )}

          <div>
            <p className={label}>What it is</p>
            {typesUnread && <ReadFailed unread={typesUnread} />}
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="What it is">
              {types.map((type) => (
                <button key={type.id} type="button" role="radio" aria-checked={kind === type.id} onClick={() => { setKind(type.id); setPickedVersion(undefined) }} className={kindButton(kind === type.id)}>
                  <span className="block text-sm font-semibold text-slate-100">{type.label}</span>
                  <span className="block text-xs leading-snug text-slate-400">{type.summary}</span>
                </button>
              ))}
              {typesRead.isSuccess && (
                <button type="button" role="radio" aria-checked={kind === EXISTING} onClick={() => { setKind(EXISTING); setPickedVersion(undefined) }} className={kindButton(kind === EXISTING)}>
                  <span className="block text-sm font-semibold text-slate-100">A folder or repository you already have</span>
                  <span className="block text-xs leading-snug text-slate-400">Koala works in it where it is.</span>
                </button>
              )}
            </div>
            {chosen?.versions && (
              <div className="mt-3" role="radiogroup" aria-label={`${chosen.versions.of} version`}>
                <p className={label}>{chosen.versions.of} version</p>
                <div className="flex flex-wrap gap-2">
                  {chosen.versions.choices.map((choice) => (
                    <button key={choice.version} type="button" role="radio" aria-checked={version === choice.version} onClick={() => setPickedVersion(choice.version)} className={`rounded-md border px-3 py-1.5 text-xs cursor-pointer ${version === choice.version ? 'border-[var(--leaf)] bg-[var(--leaf-stem)]/20 text-slate-100' : 'border-[var(--bark-600)] text-slate-400 hover:bg-[var(--bark-700)]'}`}>
                      {chosen.versions!.of} {choice.version}{choice.version === chosen.versions!.default ? ' (default)' : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {chosen && (
              <>
                <p className="mt-3 border-l-2 border-[var(--leaf)] pl-3 text-xs leading-relaxed text-slate-400">
                  <strong className="text-slate-300">Done means:</strong> {chosen.doneMeans}
                  {answers
                    ? ' It produces an answer, so its project has no repository: nothing is built or deployed.'
                    : ' Its project has a repository whose every push builds and deploys to your cluster.'}
                </p>
                <details className="mt-2 text-xs text-slate-400">
                  <summary className="cursor-pointer text-slate-300">What a plan of this kind becomes</summary>
                  <div className="mt-2 max-h-64 overflow-y-auto"><Becomes typeId={chosen.id} /></div>
                </details>
              </>
            )}
            {answers && (
              <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm text-slate-300">
                <input type="checkbox" className="mt-0.5" checked={alone} onChange={(event) => setAlone(event.target.checked)} />
                <span>Just for me: run it without a project. Nobody can be invited and it has no room for everyone; you can make it a project later.</span>
              </label>
            )}
          </div>

          {kind === EXISTING && <ExistingSource clusters={clusters} />}

          {!justMe && (
            <div>
              <label className={label} htmlFor="new-project-people">Who to invite</label>
              <textarea id="new-project-people" aria-label="People to invite" rows={2} value={people} onChange={(event) => setPeople(event.target.value)} placeholder="Email addresses, separated by commas or lines" className={`${input} resize-none`} />
              <p className="mt-1 text-xs text-slate-500">Each joins with the project's usual role; change it under People.</p>
            </div>
          )}

          {kind !== EXISTING && (
            <div>
              <label className={label} htmlFor="new-project-message">{justMe ? 'What do you want to know, or have made?' : 'The first message in # general'}</label>
              <textarea id="new-project-message" aria-label="What you want" rows={3} required={justMe} value={message} onChange={(event) => setMessage(event.target.value)} className={`${input} resize-none`} />
              <p className="mt-1 text-xs text-slate-500">{justMe ? `Koala begins as soon as you ask, and the next page shows it working and then its result. It is kept under ${WITHOUT_A_PROJECT}.` : 'It becomes the plan\'s goal, and Koala is asked it in # general so it answers with a plan.'}</p>
            </div>
          )}

          {problem && <p role="alert" className="text-sm text-rose-300">{problem}</p>}

          <div className="flex justify-end">
            <Button submit look="primary" disabled={!kind || make.isPending}>{justMe ? (make.isPending ? 'Beginning…' : 'Ask Koala') : make.isPending ? 'Making it…' : 'Make the project'}</Button>
          </div>
        </form>
      </Card>
    </div>
  )
}

export default NewProject
