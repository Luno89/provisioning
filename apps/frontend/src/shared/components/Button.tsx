import type { ReactNode } from 'react'

export type ButtonLook = 'quiet' | 'primary' | 'danger'

const LOOK: Record<ButtonLook, string> = {
  quiet: 'border-[var(--bark-600)] text-slate-200 hover:bg-[var(--bark-700)]',
  primary: 'border-[var(--leaf-stem)] bg-[var(--leaf-stem)] font-semibold text-white hover:bg-[var(--leaf)]',
  danger: 'border-red-900 text-red-400 hover:bg-red-950/50',
}

interface Shared { children: ReactNode; look?: ButtonLook; small?: boolean; disabled?: boolean; label?: string }

export type ButtonProps = Shared & ({ submit: true; onClick?: () => void } | { submit?: false; onClick: () => void })

const shape = (look: ButtonLook, small: boolean): string =>
  `inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] border transition-colors disabled:cursor-default disabled:opacity-50 ${small ? 'px-[9px] py-[3px] text-xs' : 'px-3 py-1.5 text-[13px]'} ${LOOK[look]}`

export function Button({ children, onClick, look = 'quiet', small = false, disabled = false, label, submit = false }: ButtonProps) {
  return (
    <button
      type={submit ? 'submit' : 'button'}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={shape(look, small)}
    >
      {children}
    </button>
  )
}

export interface ButtonLinkProps { children: ReactNode; href: string | undefined; look?: ButtonLook; small?: boolean; label?: string; away?: boolean }

export function ButtonLink({ children, href, look = 'quiet', small = false, label, away = false }: ButtonLinkProps) {
  return (
    <a href={href} aria-label={label} className={shape(look, small)} {...(away ? { target: '_blank', rel: 'noreferrer' } : {})}>
      {children}
    </a>
  )
}
