export type PathPart = string | number

export const apiPath = (literals: TemplateStringsArray, ...parts: readonly PathPart[]): string =>
  String.raw({ raw: literals }, ...parts.map((part) => encodeURIComponent(part)))
