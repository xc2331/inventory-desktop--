// Stage native icons and version metadata before electron-builder hashes the helpers.
const config = require('../package.json').build
config.files = config.files.filter(s=>!s.startsWith('native/'))
for (const name of ['win-event','browser-probe']) {
  config.files.push({from:'native/lifelog-service/bin/portable-resources',to:'native/'+name+'/bin',filter:[name+'.exe']})
}
module.exports = config
