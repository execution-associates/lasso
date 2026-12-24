// In pixel mouse mode (DECSET 1016) a program divides a report by the cell size
// it was told (`toldCell`), while xterm reports the browser's own pixels.

import { toldCell } from "@throne/protocol"

// oxlint-disable-next-line no-control-regex -- the escape is the report's own
const pixelReport = /^\x1b\[<(\d+);(-?\d+);(-?\d+)([Mm])$/

export const toToldPixels = (
  data: string,
  cell: { readonly width: number; readonly height: number },
): string => {
  const report = pixelReport.exec(data)
  if (!report || !(cell.width > 0) || !(cell.height > 0)) return data
  const [, button, x, y, final] = report
  const across = Math.floor((Number(x) * toldCell.width) / cell.width)
  const down = Math.floor((Number(y) * toldCell.height) / cell.height)
  return `\x1b[<${button};${across};${down}${final}`
}

/** Whether reports are in pixels after `?<params>h` or `l`: 1006 and 1016 replace each other. */
export const pixelsAfter = (
  now: boolean,
  params: ReadonlyArray<number | ReadonlyArray<number>>,
  set: boolean,
): boolean =>
  params.reduce<boolean>(
    (inPixels, param) => (param === 1016 ? set : param === 1006 ? false : inPixels),
    now,
  )
