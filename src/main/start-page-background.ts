import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import { writeFileAtomic } from '../shared/atomic'
import { cobrowseDir } from '../shared/endpoint'
import { DEFAULT_START_PAGE_BACKGROUND_MODE, type StartPageBackground } from '../shared/protocol'
import { imageSize, sanitizeAssetName } from './assets'

const maxSourceBytes = 24 * 1024 * 1024
const maxStoredBytes = 6 * 1024 * 1024
const maxSourcePixels = 64_000_000
const maxRenderSide = 2560
const jpegPrefix = 'data:image/jpeg;base64,'

function backgroundFile(): string {
  return path.join(cobrowseDir(), 'start-page-background.json')
}

export function readStartPageBackground(): StartPageBackground {
  const file = backgroundFile()
  try {
    if (fs.statSync(file).size > maxStoredBytes) return { mode: DEFAULT_START_PAGE_BACKGROUND_MODE }
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StartPageBackground> | null
    const image = stored?.custom
    const custom = typeof image?.name === 'string' && typeof image.src === 'string' && image.src.startsWith(jpegPrefix)
      ? { name: sanitizeAssetName(image.name), src: image.src }
      : undefined
    // 'none' 是用户的显式选择，必须原样保留；只有无法识别的值才回落到默认插图。
    const mode = stored?.mode === 'none' || stored?.mode === 'default' || (stored?.mode === 'custom' && custom)
      ? stored.mode
      : DEFAULT_START_PAGE_BACKGROUND_MODE
    return { mode, ...(custom ? { custom } : {}) }
  } catch {
    return { mode: DEFAULT_START_PAGE_BACKGROUND_MODE }
  }
}

export function saveStartPageBackground(background: StartPageBackground): void {
  const json = JSON.stringify(background)
  if (Buffer.byteLength(json) > maxStoredBytes) throw new Error('normalised wallpaper exceeds storage limit')
  writeFileAtomic(backgroundFile(), json)
}

export async function decodeStartPageBackground(file: string): Promise<StartPageBackground['custom']> {
  if (!/\.(png|jpe?g)$/i.test(file)) return undefined
  const info = await fs.promises.stat(file)
  if (!info.isFile() || info.size > maxSourceBytes) return undefined
  const bytes = await fs.promises.readFile(file)
  if (bytes.length > maxSourceBytes) return undefined
  const size = imageSize(bytes)
  if (!size?.width || !size.height || size.width * size.height > maxSourcePixels) return undefined
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return undefined
  const { width, height } = image.getSize()
  const scale = Math.min(1, maxRenderSide / Math.max(width, height))
  const resized = scale === 1 ? image : image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  })
  const jpeg = resized.toJPEG(86)
  if (!jpeg.length) return undefined
  return { name: sanitizeAssetName(file), src: jpegPrefix + jpeg.toString('base64') }
}
