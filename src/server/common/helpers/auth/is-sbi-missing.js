/** @param {unknown} sbi */
export function isSbiMissing(sbi) {
  return !sbi || (typeof sbi === 'string' && ['', 'undefined', 'null'].includes(sbi.trim()))
}
