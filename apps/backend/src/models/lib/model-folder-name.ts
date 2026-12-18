export function computeModelFolderName(modelRepo: string, revision?: string, file?: string): string {
  return `${modelRepo}${revision ? `--${revision}` : ''}${file ? `/${file}` : ''}`
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
