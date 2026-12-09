import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const layerPlace = (piece: string, project: string, folder: string = tmpdir()): string => join(folder, project ? `${piece}-${project}` : piece);
