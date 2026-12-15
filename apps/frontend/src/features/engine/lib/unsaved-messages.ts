interface Said {
  id?: string | undefined;
  role: 'user' | 'assistant' | 'notice';
  runId?: string | undefined;
}

const savedAs = (saved: readonly Said[], message: Said): boolean =>
  saved.some((one) => (message.id ? one.id === message.id : Boolean(message.runId) && one.runId === message.runId && one.role === message.role));

export function unsavedMessages<S extends Said, T extends Said>(saved: readonly S[], local: readonly T[]): T[] {
  return local.filter((message) => !savedAs(saved, message));
}
