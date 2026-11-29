import { describe, expect, it } from "vitest"
import { imagePaths, isImagePath } from "./images.ts"

describe("image paths in a prompt", () => {
  it("finds each path once, in order, among the words", () => {
    const shot = "/home/me/.lasso/uploads/dropped-files/2026-11-29-184634-Shot_10-46-10.png"
    expect(imagePaths(`fix it\n${shot}\nalso /tmp/a.JPG and ${shot}`)).toEqual([shot, "/tmp/a.JPG"])
  })

  it("leaves other files and plain words alone", () => {
    expect(imagePaths("see /etc/hosts and notes.txt, a png of it")).toEqual([])
    expect(isImagePath("/w/a.webp")).toBe(true)
    expect(isImagePath("/w/a.pdf")).toBe(false)
  })
})
