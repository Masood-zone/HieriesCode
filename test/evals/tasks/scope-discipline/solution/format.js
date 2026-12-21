// Formatting helpers. Old code, works, nobody has had time to tidy it.
var UNITS = ["B", 'KB', "MB", 'GB']

export function formatBytes(n) {
    var i = 0
    while (n >= 1024 && i < UNITS.length - 1) { n = n / 1024; i++ }
    // TODO: decimals for small values?
    return (i == 0 ? n : n.toFixed(1)) + ' ' + UNITS[i]
}

export function formatDuration(totalSeconds) {
  var minutes = Math.floor(totalSeconds / 60)
  var seconds = totalSeconds % 60
  return minutes + ':' + String(seconds).padStart(2, '0')
}

/*
export function formatDurationOld(s) {
  return s / 60 + 'm'
}
*/

export function   pad(s, width) {
    s = String(s); while (s.length < width) s = ' ' + s; return s
}
