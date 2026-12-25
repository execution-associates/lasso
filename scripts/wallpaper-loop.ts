#!/usr/bin/env bun
// Turns a generated clip into a backdrop's loop, beside its still:
//
//   bun scripts/wallpaper-loop.ts <clip.mp4> packages/ui/public/wallpapers/<theme>/<file>.mp4
//
// A clip made with the still as its first and last frame still jumps a little
// where it repeats, so its last second is faded into its first. It plays its
// frames at 15 a second: slower than it was made, and fewer repaints of a page
// that blurs what is behind its bars. H.264 without sound, which every browser
// plays by itself.
const [clip, out] = process.argv.slice(2)
if (!clip || !out) {
  console.error("usage: bun scripts/wallpaper-loop.ts <clip.mp4> <out.mp4>")
  process.exit(2)
}
export {}

const FADE = 24
const FPS = 15

const run = async (...argv: ReadonlyArray<string>): Promise<string> => {
  const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "inherit" })
  const text = await new Response(child.stdout).text()
  if ((await child.exited) !== 0) throw new Error(`${argv[0]} failed`)
  return text.trim()
}

const count = "-v error -select_streams v:0 -count_packets"
const show = "-show_entries stream=nb_read_packets -of csv=p=0"
const frames = Number(await run("ffprobe", ...`${count} ${show}`.split(" "), clip))
if (!(frames > FADE * 3)) throw new Error(`${clip} has ${frames} frames, too few to loop`)
const tail = frames - FADE

const graph = [
  `[0:v]settb=1/${FPS},setpts=N,split=3[a][b][c]`,
  `[a]trim=start_frame=${FADE}:end_frame=${tail},setpts=N[body]`,
  `[b]trim=start_frame=${tail},setpts=N[end]`,
  `[c]trim=end_frame=${FADE},setpts=N[head]`,
  `[end][head]blend=all_expr='A+(B-A)*(N+1)/${FADE + 1}'[seam]`,
  `[body][seam]concat=n=2:v=1,setpts=N/${FPS}/TB[v]`,
].join(";")
const encode = `-map [v] -an -r ${FPS} -c:v libx264 -preset slow -crf 27 -pix_fmt yuv420p -movflags +faststart`
const input = ["-v", "error", "-y", "-i", clip, "-filter_complex", graph]
await run("ffmpeg", ...input, ...encode.split(" "), out)
console.log(`${out}: ${(Bun.file(out).size / 1e6).toFixed(1)} MB`)
