import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

// Apply an ad-hoc deep bundle signature for internal macOS builds so Info.plist,
// Sealed Resources, and Apple Silicon Mach-O slices pass `codesign --verify --deep --strict`.
export default async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })
}
