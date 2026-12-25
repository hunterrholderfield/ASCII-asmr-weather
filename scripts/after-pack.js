'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

/**
 * Runs after an app is assembled and before it is archived.
 * 1. Turns off Electron switches that let other programs run code inside the app.
 * 2. Ad-hoc signs macOS apps when building on another system. This must come
 *    last: any later change to the bundle would break the signature.
 */
exports.default = async function afterPack(context) {
  const { FuseVersion, FuseV1Options } = require('@electron/fuses');
  await context.packager.addElectronFuses(context, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
  });

  if (context.electronPlatformName !== 'darwin' || process.platform === 'darwin') return;

  const name = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, name);
  const rcodesign = process.env.RCODESIGN || 'rcodesign';
  console.log(`  • ad-hoc signing  file=${path.relative(process.cwd(), appPath)}`);
  try {
    execFileSync(rcodesign, ['sign', appPath], { stdio: 'pipe' });
  } catch (error) {
    throw new Error(
      `Could not ad-hoc sign ${name}. Run scripts/dist.sh, which fetches rcodesign, ` +
        `or set RCODESIGN to its path.\n${error.stderr || error.message}`
    );
  }
};
