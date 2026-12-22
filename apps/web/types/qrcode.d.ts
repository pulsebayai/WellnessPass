// Minimal local types for `qrcode` 1.5.4, which ships none (13 spec API §6, decision 5). Only what the console poster
// routes use: toBuffer with PNG options, as a default export.
declare module 'qrcode' {
  export type QRCodeToBufferOptions = {
    type?: 'png';
    width?: number;
    margin?: number;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
    color?: { dark?: string; light?: string };
  };
  export function toBuffer(text: string, options?: QRCodeToBufferOptions): Promise<Buffer>;
  const QRCode: { toBuffer: typeof toBuffer };
  export default QRCode;
}
