import { TerraformOutput, type TerraformStack } from 'cdktf';

export function outputOf(stack: TerraformStack, value: string): TerraformOutput {
  return new TerraformOutput(stack, 'value', { value });
}
