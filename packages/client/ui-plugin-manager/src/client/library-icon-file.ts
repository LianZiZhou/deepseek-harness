/** Turns an image file the user picks into the small `data:` URL the Host stores as an item's icon. */

/** Edge length of a stored icon in pixels, twice its largest size on the page. */
const ICON_PIXELS = 96

/** Image types the picker offers. */
export const ICON_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml'

/**
 * Scale an image into a square icon.
 * @param file - the picked file.
 * @returns the icon as a PNG `data:` URL, or `undefined` when the browser cannot read the file as an image.
 */
export async function iconOf(file: File): Promise<string | undefined> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = ICON_PIXELS
    canvas.height = ICON_PIXELS
    const scale = Math.min(ICON_PIXELS / (image.naturalWidth || ICON_PIXELS), ICON_PIXELS / (image.naturalHeight || ICON_PIXELS))
    const width = (image.naturalWidth || ICON_PIXELS) * scale
    const height = (image.naturalHeight || ICON_PIXELS) * scale
    canvas.getContext('2d')?.drawImage(image, (ICON_PIXELS - width) / 2, (ICON_PIXELS - height) / 2, width, height)
    return canvas.toDataURL('image/png')
  } catch (_undecodable) {
    // `decode` rejects a file that is not an image; the caller says so.
    return undefined
  } finally {
    URL.revokeObjectURL(url)
  }
}
