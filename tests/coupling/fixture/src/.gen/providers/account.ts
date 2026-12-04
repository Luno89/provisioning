export class AccountMetadataOutputReference {
  constructor(private readonly path: string) {}
  get name(): string { return `${this.path}.name`; }
}

export function accountToTerraform(name: string): Record<string, string> {
  return { name };
}
