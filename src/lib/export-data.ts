type Row = Record<string, unknown>
type At = { table: string; cursor: string | null }
export type ExportPage = {
  business: unknown
  table: string
  rows: Row[]
  next: At | null
}

/** Every page of the export (`dataExport.page`), put together table by table. */
export async function readExport(load: (at?: At) => Promise<ExportPage>) {
  const tables: Record<string, Row[]> = {}
  let page = await load()
  const { business } = page
  for (;;) {
    const rows = (tables[page.table] ??= [])
    for (const row of page.rows) rows.push(row)
    if (!page.next) return { exportedAt: Date.now(), business, tables }
    page = await load(page.next)
  }
}
