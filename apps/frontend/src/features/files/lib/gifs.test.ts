import { describe, expect, it } from 'vitest'
import { MOST_PICTURE_BYTES } from '@koala/engine-core/picture-limits'
import { MOST_GIF, tooBigGif } from './gifs'

const file = (name: string, type: string, size: number) => ({ name, type, size })

describe('a gif too big to send', () => {
  it('is said so before it is sent, by its type or its name, and up to the limit it is not', () => {
    expect(MOST_GIF).toBe('25.0 MB')
    const why = 'A gif may be 25.0 MB at most, and this one is larger'
    expect(tooBigGif(file('party.gif', 'image/gif', MOST_PICTURE_BYTES))).toBeUndefined()
    expect(tooBigGif(file('party.GIF', '', MOST_PICTURE_BYTES + 1))).toBe(why)
    expect(tooBigGif(file('party', 'image/gif', MOST_PICTURE_BYTES + 1))).toBe(why)
  })

  it('says nothing of any other file, however large', () => {
    expect(tooBigGif(file('film.mp4', 'video/mp4', MOST_PICTURE_BYTES * 9))).toBeUndefined()
  })
})
