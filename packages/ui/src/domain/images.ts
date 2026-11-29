// Image paths in a prompt, as today's lasso finds them: a pasted or dropped
// picture is a path in the text, and the form shows each one it names.
const imagePath = /\/[\w\-/.]+\.(?:png|jpe?g|gif|webp)/gi

/** Every image path the text names, once each, in the order written. */
export const imagePaths = (text: string): ReadonlyArray<string> => [
  ...new Set(text.match(imagePath) ?? []),
]

/** Whether a path is an image's, by its ending. */
export const isImagePath = (path: string): boolean => /\.(?:png|jpe?g|gif|webp)$/i.test(path)
