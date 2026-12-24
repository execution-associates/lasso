/**
 * The system's file picker for a composer's +, and what a picked file needs
 * before it goes up.
 *
 * The input lives in the document, hidden. iOS Safari opens the picker for an
 * input that is not in the document but may never say what was picked: the
 * photo came back to nothing, with no chip and no error.
 */
export const filePicker = (chose: (files: ReadonlyArray<File>) => void) => {
  const input = document.createElement("input")
  input.type = "file"
  input.multiple = true
  input.tabIndex = -1
  input.setAttribute("aria-hidden", "true")
  input.setAttribute("data-file-picker", "")
  // Hidden by size and opacity, not display:none, which some WebKits refuse to open.
  Object.assign(input.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "1px",
    height: "1px",
    opacity: "0",
    pointerEvents: "none",
  })
  const changed = () => {
    const files = [...(input.files ?? [])]
    // Cleared, so the same file can be picked twice in a row.
    input.value = ""
    if (files.length > 0) chose(files)
  }
  input.addEventListener("change", changed)
  document.body.append(input)
  return {
    open: () => input.click(),
    dispose: () => {
      input.removeEventListener("change", changed)
      input.remove()
    },
  }
}

const heicName = /\.(heic|heif)$/i

/** Whether a file is a HEIC or HEIF photo, as an iPhone takes them. */
export const isHeic = (file: File): boolean =>
  /^image\/hei[cf](-sequence)?$/i.test(file.type) || heicName.test(file.name)

/**
 * A HEIC photo as a JPEG, where this browser can read it (Safari can), so a
 * bot and every browser can see it. Anything else, or a HEIC this browser
 * cannot read, goes as it is.
 */
export const uploadable = async (file: File): Promise<File> => {
  if (!isHeic(file) || typeof createImageBitmap !== "function") return file
  try {
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement("canvas")
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0)
    bitmap.close()
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.9))
    if (!blob || blob.size === 0) return file
    const name = heicName.test(file.name) ? file.name.replace(heicName, ".jpg") : "photo.jpg"
    return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified })
  } catch {
    return file
  }
}

/**
 * Why an upload failed, said so a person can act on it. A fetch that never
 * got an answer (Safari's "Load failed", Chrome's "Failed to fetch") means the
 * bytes did not reach throne: the connection dropped, or the sign-in lapsed.
 */
export const uploadFailure = (error: unknown): string => {
  if (error instanceof TypeError) {
    return `it did not reach throne (${error.message}): check the connection, or reload to sign in again`
  }
  return error instanceof Error ? error.message : String(error)
}
