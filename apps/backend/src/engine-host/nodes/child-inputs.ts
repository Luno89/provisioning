export const childInputs = (inputs: Record<string, unknown>): Record<string, unknown> => ({
  ...inputs,
  message: typeof inputs.message === 'string' ? inputs.message : '',
});
