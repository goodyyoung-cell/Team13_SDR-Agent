// 아이콘 PNG를 코드로 그린다 (외부 이미지 없이). 남색 둥근 사각형 + 흰 말풍선 + 점 세 개
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = px(x + 0.5, y + 0.5);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const NAVY = [30, 58, 95, 255], WHITE = [255, 255, 255, 255], CLEAR = [0, 0, 0, 0], TEAL = [20, 184, 166, 255];
function pixel(S) {
  return (x, y) => {
    const u = x / S, v = y / S, r = 0.2;
    // 둥근 사각형 바깥은 투명
    const cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
    if ((u - cx) ** 2 + (v - cy) ** 2 > r * r) return CLEAR;
    // 말풍선 (타원 + 꼬리)
    const ex = (u - 0.5) / 0.34, ey = (v - 0.46) / 0.26;
    const inBubble = ex * ex + ey * ey <= 1;
    const inTail = v > 0.6 && v < 0.82 && u > 0.3 && u < 0.46 && (u - 0.3) < (0.82 - v) * 0.8;
    if (inBubble || inTail) {
      for (const dx of [0.36, 0.5, 0.64]) if ((u - dx) ** 2 + (v - 0.46) ** 2 < 0.052 ** 2) return dx === 0.64 ? TEAL : NAVY;
      return WHITE;
    }
    return NAVY;
  };
}
mkdirSync("public/icons", { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(`public/icons/icon${s}.png`, png(s, pixel(s)));
console.log("아이콘 생성 완료");
