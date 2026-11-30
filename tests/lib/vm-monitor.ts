export function monitorRefusal(answer: string, command: string): string | undefined {
  const after = answer.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').split(command).slice(1).join(command);
  const said = after.split('(qemu)')[0]!.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(' ');
  return /could not|error|invalid|does not|no such/i.test(said) ? said : undefined;
}
