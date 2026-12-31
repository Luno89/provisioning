export interface GpuPickProps {
  id: string
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  problem?: string | undefined
  onPick: (value: string) => void
}

export function GpuPick({ id, label, value, options, problem, onPick }: GpuPickProps) {
  return (
    <div>
      <label htmlFor={id} className="block text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">{label}</label>
      <select id={id} value={value} onChange={(e) => onPick(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none transition-all">
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      {problem && <p className="text-[11px] text-amber-400/90 mt-2">{problem}</p>}
    </div>
  )
}
