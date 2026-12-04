import { AccountMetadataOutputReference, accountToTerraform } from '../.gen/providers/account.js';

export function accountFor(name: string): string {
  return new AccountMetadataOutputReference(accountToTerraform(name).name ?? name).name;
}
