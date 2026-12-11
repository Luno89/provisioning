import { promisify } from 'node:util';

type Call = (...args: unknown[]) => unknown;

export function beforeEachCall(real: Call, before: (...args: unknown[]) => void): Call {
  const wrapped: Call = (...args) => {
    before(...args);
    return real(...args);
  };
  const { [promisify.custom]: custom, ...kept } = Object.getOwnPropertyDescriptors(real) as Record<string | symbol, PropertyDescriptor>;
  Object.defineProperties(wrapped, kept);
  if (custom && typeof custom.value === 'function') {
    const realCustom = custom.value as Call;
    Object.defineProperty(wrapped, promisify.custom, {
      value: (...args: unknown[]) => {
        before(...args);
        return realCustom(...args);
      },
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return wrapped;
}
