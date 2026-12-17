// Downloads can begin long after a click or redirect. Keep the native save
// prompt through redirects and for new popups, until a human loads a new page.
const sources = new WeakMap<object, symbol>()

export function markAgentDownloadSource(contents: object): void {
  sources.set(contents, Symbol())
}

export function isAgentDownloadSource(contents: object): boolean {
  return sources.has(contents)
}

export async function navigateAsHuman(contents: { loadURL(url: string): Promise<void> }, url: string): Promise<void> {
  const marker = sources.get(contents)
  await contents.loadURL(url)
  if (marker && sources.get(contents) === marker) sources.delete(contents)
}
