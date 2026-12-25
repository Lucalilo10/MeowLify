const { rcedit } = require('rcedit');
const path = require('path');
(async () => {
  const exe = path.join(__dirname, '..', 'dist', 'MeowLify-win32-x64', 'MeowLify.exe');
  const icon = path.join(__dirname, '..', 'assets', 'icon.ico');
  try {
    await rcedit(exe, { icon });
    console.log('ICON SET OK ->', exe);
  } catch (e) {
    console.error('ICON SET FAILED', e);
    process.exit(1);
  }
})();