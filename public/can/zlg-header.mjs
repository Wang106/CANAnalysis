// CANTest / ZCAN table header. Analysis pages import only this check so they can
// reject the file. The row parser stays in zlg-text.mjs for format conversion.

export function isZlgCanTestHeader(line) {
  return /序号/.test(line) && /时间标识/.test(line) && /帧ID/.test(line) && /数据长度/.test(line) && /数据/.test(line);
}
