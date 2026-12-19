export class NestedPath {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }
}

export const nestedPath = (path: string): NestedPath => new NestedPath(path);

export type PathPart = string | number | NestedPath;

const encoded = (part: PathPart): string =>
  part instanceof NestedPath ? part.path.split('/').map((name) => encodeURIComponent(name)).join('/') : encodeURIComponent(part);

export const apiPath = (literals: TemplateStringsArray, ...parts: readonly PathPart[]): string =>
  String.raw({ raw: literals }, ...parts.map(encoded));
