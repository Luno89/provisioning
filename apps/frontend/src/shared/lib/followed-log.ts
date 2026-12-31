const startsLine = (text: string, at: number): boolean => at === 0 || text[at - 1] === '\n'

export function followedLog(read: string, heard: string): string {
  if (!heard) return read
  const line = heard.slice(0, heard.indexOf('\n') + 1) || heard
  for (let at = read.indexOf(line); at !== -1; at = read.indexOf(line, at + 1)) {
    if (!startsLine(read, at)) continue
    const again = read.length - at
    if (heard.length >= again ? heard.startsWith(read.slice(at)) : read.startsWith(heard, at)) return read.slice(0, at) + (heard.length >= again ? heard : read.slice(at))
  }
  return read + heard
}
