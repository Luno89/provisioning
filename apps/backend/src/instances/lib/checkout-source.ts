export const CHECKOUT_SOURCE = 'koala-checkout:///';

export const checkoutSourceOf = (path: string): string => `${CHECKOUT_SOURCE}${path}`;
