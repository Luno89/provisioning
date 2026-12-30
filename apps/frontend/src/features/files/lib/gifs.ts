import { MOST_PICTURE_BYTES } from '@koala/engine-core/picture-limits'
import { sizeText } from './file-drop'

export const MOST_GIF = sizeText(MOST_PICTURE_BYTES)

const isGif = (file: Pick<File, 'name' | 'type'>): boolean => file.type === 'image/gif' || /\.gif$/i.test(file.name)

export const tooBigGif = (file: Pick<File, 'name' | 'type' | 'size'>): string | undefined =>
  isGif(file) && file.size > MOST_PICTURE_BYTES ? `A gif may be ${MOST_GIF} at most, and this one is larger` : undefined
