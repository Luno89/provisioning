import { createElement, type ReactNode } from 'react'

interface LinkProps {
  children: ReactNode
  to: string
  params?: Record<string, string>
  className?: string
}

const linkToPath = ({ children, to, params, className }: LinkProps) =>
  createElement('a', { className, href: Object.entries(params ?? {}).reduce((path, [key, value]) => path.replace(`$${key}`, value), to) }, children)

export const explorerRouter = (params: Readonly<Record<string, string | undefined>>, navigate: (...args: never[]) => unknown = () => undefined) => ({
  useParams: () => params,
  useSearch: () => ({ version: params.version }),
  useNavigate: () => navigate,
  Link: linkToPath,
})
