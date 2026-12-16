const count = new Intl.NumberFormat('bg-BG')
const size = new Intl.NumberFormat('bg-BG', { maximumFractionDigits: 1 })

const KB = 1024
const MB = 1024 * KB
const GB = 1024 * MB

/** How many: digits in groups of three from five on, "999" and "20 000". */
export const formatCount = (value: number) => count.format(value)

/** The size of files: "0 KB", "340 KB", "12,5 MB", "1 GB". */
export function formatSize(bytes: number): string {
  // Anything stored shows as at least 1 KB, and rounds within its unit.
  if (bytes < MB) return `${size.format(Math.ceil(bytes / KB))} KB`
  if (bytes < GB) return `${size.format(bytes / MB)} MB`
  return `${size.format(bytes / GB)} GB`
}
