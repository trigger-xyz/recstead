import assert from 'node:assert/strict';

/** The elements of a file, read without the library. Stops where the file breaks off. @param {Buffer} bytes */
export function* elements(bytes) {
  for (let at = 0; at < bytes.length;) {
    const idWidth = Math.clz32(bytes[at]) - 23;
    const sizeWidth = Math.clz32(bytes[at + idWidth] ?? 0) - 23;
    const body = at + idWidth + sizeWidth;
    if (body > bytes.length) return;
    const id = bytes.subarray(at, at + idWidth).toString('hex');
    const size = [...bytes.subarray(at + idWidth, body)].reduce((value, byte, index) => value * 256 + (index ? byte : byte & 0xff >> sizeWidth), 0);
    const opened = ['18538067', '1f43b675', 'a0'].includes(id);
    assert(opened || size < 2 ** (7 * sizeWidth) - 1, `the size of ${id} is unknown`);
    const end = opened ? body : body + size;
    if (end > bytes.length) return;
    yield { id, at, body, end };
    at = end;
  }
}
/** The elements in one of them. @param {Buffer} bytes @param {{ body: number, end: number }} element */
export const inside = (bytes, { body, end }) => [...elements(bytes.subarray(body, end))].map(child => ({ ...child, bytes: bytes.subarray(body + child.body, body + child.end) }));
