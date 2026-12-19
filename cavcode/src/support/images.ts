// Screenshots for a report: PNG, JPEG or WebP, recognised by their bytes, at most 2 MB each and 5 per report. They
// travel under a generic name, so the file's own name and folder stay on the computer.
import fs from "fs"
import { type ImageType, Limits, type ReportImage, SupportError } from "./types"

const extension: Record<ImageType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }

/** The image type from the file's first bytes, or undefined when it is none of the three. */
export function sniff(bytes: Uint8Array): ImageType | undefined {
  const at = (offset: number, ...values: number[]) => values.every((value, index) => bytes[offset + index] === value)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png"
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg"
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"
  return undefined
}

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`

function checkSize(size: number, label: string) {
  if (size === 0) throw new SupportError("invalid", `${label} is empty.`, { field: "images" })
  if (size > Limits.imageBytes)
    throw new SupportError(
      "invalid",
      `${label} is ${megabytes(size)}; images can be at most ${megabytes(Limits.imageBytes)}.`,
      { field: "images" },
    )
}

/** Checks one image's bytes; `label` names it in messages, `index` (from 1) gives it its generic name. */
export function image(bytes: Uint8Array<ArrayBuffer>, index: number, label = `image ${index}`): ReportImage {
  checkSize(bytes.length, label)
  const type = sniff(bytes)
  if (!type) throw new SupportError("invalid", `${label} is not a PNG, JPEG or WebP image.`, { field: "images" })
  return { name: `image-${index}.${extension[type]}`, type, bytes }
}

/** Reads and checks the images given on the command line. */
export function readImages(files: readonly string[]): ReportImage[] {
  if (files.length > Limits.images)
    throw new SupportError(
      "invalid",
      `A report can carry at most ${Limits.images} images; ${files.length} were given.`,
      {
        field: "images",
      },
    )
  return files.map((file, position) => {
    let bytes: Uint8Array<ArrayBuffer>
    try {
      checkSize(fs.statSync(file).size, file)
      bytes = new Uint8Array(fs.readFileSync(file))
    } catch (error) {
      if (error instanceof SupportError) throw error
      throw new SupportError("invalid", `Cannot read the image ${file}: ${(error as Error).message}`, {
        field: "images",
      })
    }
    return image(bytes, position + 1, file)
  })
}
