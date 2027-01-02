// Two 16×16 frames, red and blue. A valid GIF comment extension takes the
// fixture over the thumbnail threshold without changing the displayed image.
export function feedGif() {
  const gif = Buffer.from('R0lGODlhEAAQAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAEAAQAAAIHQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFgQEBACH5BAEUAAEALAAAAAAQABAAgQAA/wAAAAAAAAAAAAgdAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWBAQEAOw==', 'base64')
  const comment = Buffer.concat([Buffer.from([255]), Buffer.alloc(255, 65)])
  return Buffer.concat([gif.subarray(0, -1), Buffer.from([33, 254]), ...Array(1024).fill(comment), Buffer.from([0, 59])])
}
