// The two JS fragments are embedded as source with Bun's text loader.
declare module "*omp-asks.js" {
  const source: string
  export default source
}
declare module "*omp-extension.js" {
  const source: string
  export default source
}
