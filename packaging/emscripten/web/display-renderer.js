// display-renderer.js - Binary 2D command buffer decoder & Canvas2D replayer.
// Matches opcodes emitted by vm/src/wasm/prims/webDisplayPrims.cpp.
// Works on OffscreenCanvas (inside display-worker.js) or HTMLCanvasElement (fallback).

const OP_SURFACE_CREATE  = 0x01;
const OP_SURFACE_DESTROY = 0x02;
const OP_SET_COLOR       = 0x03;
const OP_FILL_RECT       = 0x04;
const OP_STROKE_RECT     = 0x05;
const OP_LINE            = 0x06;
const OP_POLY            = 0x07;
const OP_ARC             = 0x08;
const OP_BEZIER          = 0x09;
const OP_TEXT            = 0x0A;
const OP_COPY_AREA       = 0x0B;
const OP_PUT_RGBA        = 0x0C;
const OP_SAVE_CLIP       = 0x0D;
const OP_RESTORE         = 0x0E;
const OP_SET_ALPHA       = 0x0F;
const OP_FLUSH           = 0x10;

const textDecoder = new TextDecoder();

function makeFontCSS(size, style) {
  const italic = (style & 2) ? 'italic ' : '';
  const bold   = (style & 1) ? 'bold ' : '';
  let family = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif';
  if (style & 4) family = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
  else if (style & 8) family = 'Georgia, "Times New Roman", serif';
  return `${italic}${bold}${size}px ${family}`;
}

export class WebDisplayRenderer {
  constructor(mainCanvas, { createOffscreen = null } = {}) {
    this.mainCanvas = mainCanvas;
    this.createOffscreen =
      createOffscreen ||
      ((w, h) => {
        if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
      });
    this.dpr = 1;
    this.width = mainCanvas.width || 1280;
    this.height = mainCanvas.height || 800;
    this.mainCtx = mainCanvas.getContext('2d', { alpha: false });
    this.surfaces = new Map();
    this.surfaces.set(0, {
      canvas: mainCanvas,
      ctx: this.mainCtx,
      width: this.width,
      height: this.height,
      scale: this.dpr,
      isBitmap: false,
    });
    this.colorCSS = 'rgb(0,0,0)';
    this.framesRendered = 0;
    this.opsExecuted = 0;

    // Initial light Self desktop backdrop
    if (this.mainCtx) {
      this.mainCtx.fillStyle = '#d8dee9';
      this.mainCtx.fillRect(0, 0, this.width, this.height);
    }
  }

  resize(width, height, dpr = 1) {
    const prevDpr = this.dpr;
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.dpr = dpr > 0 ? dpr : 1;
    this.mainCanvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.mainCanvas.height = Math.max(1, Math.round(this.height * this.dpr));
    this.mainCtx = this.mainCanvas.getContext('2d', { alpha: false });
    if (this.mainCtx) {
      this.mainCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    this.surfaces.set(0, {
      canvas: this.mainCanvas,
      ctx: this.mainCtx,
      width: this.width,
      height: this.height,
      scale: this.dpr,
      isBitmap: false,
    });

    // Rescale existing offscreen vector drawing buffers when devicePixelRatio changes
    if (this.dpr !== prevDpr) {
      for (const [id, s] of this.surfaces.entries()) {
        if (id === 0 || s.isBitmap) continue;
        const pw = Math.max(1, Math.round(s.width * this.dpr));
        const ph = Math.max(1, Math.round(s.height * this.dpr));
        const nextCanvas = this.createOffscreen(pw, ph);
        const nextCtx = nextCanvas.getContext('2d');
        if (nextCtx) {
          nextCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
          nextCtx.drawImage(s.canvas, 0, 0, s.canvas.width, s.canvas.height, 0, 0, s.width, s.height);
        }
        this.surfaces.set(id, {
          canvas: nextCanvas,
          ctx: nextCtx,
          width: s.width,
          height: s.height,
          scale: this.dpr,
          isBitmap: false,
        });
      }
    }
  }

  _getCtx(sid) {
    const s = this.surfaces.get(sid);
    return s ? s.ctx : null;
  }

  replay(arrayBuffer) {
    const u8 = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let pos = 0;
    const len = u8.byteLength;
    let sawFlush = false;

    while (pos < len) {
      const op = dv.getUint8(pos++);
      this.opsExecuted++;

      switch (op) {
        case OP_SURFACE_CREATE: {
          if (pos + 12 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const id = dv.getUint32(pos, true); pos += 4;
          const w  = Math.max(1, dv.getInt32(pos, true)); pos += 4;
          const h  = Math.max(1, dv.getInt32(pos, true)); pos += 4;
          const scale = this.dpr;
          const pw = Math.max(1, Math.round(w * scale));
          const ph = Math.max(1, Math.round(h * scale));
          const canvas = this.createOffscreen(pw, ph);
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(scale, 0, 0, scale, 0, 0);
          }
          this.surfaces.set(id, { canvas, ctx, width: w, height: h, scale, isBitmap: false });
          break;
        }

        case OP_SURFACE_DESTROY: {
          if (pos + 4 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const id = dv.getUint32(pos, true); pos += 4;
          if (id !== 0) this.surfaces.delete(id);
          break;
        }

        case OP_SET_COLOR: {
          if (pos + 4 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const r = dv.getUint8(pos++);
          const g = dv.getUint8(pos++);
          const b = dv.getUint8(pos++);
          const a = dv.getUint8(pos++);
          this.colorCSS = a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
          break;
        }

        case OP_FILL_RECT: {
          if (pos + 20 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const x   = dv.getInt32(pos, true);  pos += 4;
          const y   = dv.getInt32(pos, true);  pos += 4;
          const w   = dv.getInt32(pos, true);  pos += 4;
          const h   = dv.getInt32(pos, true);  pos += 4;
          const ctx = this._getCtx(sid);
          if (ctx) {
            ctx.fillStyle = this.colorCSS;
            ctx.fillRect(x, y, w, h);
          }
          break;
        }

        case OP_STROKE_RECT: {
          if (pos + 24 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const x   = dv.getInt32(pos, true);  pos += 4;
          const y   = dv.getInt32(pos, true);  pos += 4;
          const w   = dv.getInt32(pos, true);  pos += 4;
          const h   = dv.getInt32(pos, true);  pos += 4;
          const lw  = dv.getInt32(pos, true);  pos += 4;
          const ctx = this._getCtx(sid);
          if (ctx) {
            const off = (lw & 1) ? 0.5 : 0;
            ctx.strokeStyle = this.colorCSS;
            ctx.lineWidth = lw;
            ctx.lineJoin = 'miter';
            ctx.strokeRect(x + off, y + off, w, h);
          }
          break;
        }

        case OP_LINE: {
          if (pos + 24 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const x1  = dv.getInt32(pos, true);  pos += 4;
          const y1  = dv.getInt32(pos, true);  pos += 4;
          const x2  = dv.getInt32(pos, true);  pos += 4;
          const y2  = dv.getInt32(pos, true);  pos += 4;
          const lw  = dv.getInt32(pos, true);  pos += 4;
          const ctx = this._getCtx(sid);
          if (ctx) {
            const off = (lw & 1) ? 0.5 : 0;
            ctx.strokeStyle = this.colorCSS;
            ctx.lineWidth = lw;
            ctx.lineCap = 'square';
            ctx.beginPath();
            ctx.moveTo(x1 + off, y1 + off);
            ctx.lineTo(x2 + off, y2 + off);
            ctx.stroke();
          }
          break;
        }

        case OP_POLY: {
          if (pos + 12 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid    = dv.getUint32(pos, true); pos += 4;
          const fill   = dv.getUint8(pos++);
          const closed = dv.getUint8(pos++);
          const count  = dv.getUint16(pos, true); pos += 2;
          const lw     = dv.getInt32(pos, true);  pos += 4;
          if (pos + count * 8 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const ctx    = this._getCtx(sid);
          if (ctx && count > 0) {
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
              const px = dv.getInt32(pos, true); pos += 4;
              const py = dv.getInt32(pos, true); pos += 4;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            if (closed || fill) ctx.closePath();
            if (fill) {
              ctx.fillStyle = this.colorCSS;
              ctx.fill();
            } else {
              ctx.strokeStyle = this.colorCSS;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
          } else {
            pos += count * 8;
          }
          break;
        }

        case OP_ARC: {
          if (pos + 33 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid   = dv.getUint32(pos, true); pos += 4;
          const fill  = dv.getUint8(pos++);
          const x     = dv.getInt32(pos, true);  pos += 4;
          const y     = dv.getInt32(pos, true);  pos += 4;
          const w     = dv.getInt32(pos, true);  pos += 4;
          const h     = dv.getInt32(pos, true);  pos += 4;
          const st64  = dv.getInt32(pos, true);  pos += 4;
          const sp64  = dv.getInt32(pos, true);  pos += 4;
          const lw    = dv.getInt32(pos, true);  pos += 4;
          const ctx   = this._getCtx(sid);
          if (ctx && w > 0 && h > 0) {
            const cx = x + w / 2;
            const cy = y + h / 2;
            const rx = Math.max(0.5, w / 2);
            const ry = Math.max(0.5, h / 2);
            // X11 / Self angles: 0 deg = 3 o'clock, counter-clockwise positive
            const startRad = -(st64 / 64) * (Math.PI / 180);
            const endRad   = -((st64 + sp64) / 64) * (Math.PI / 180);
            const ccw = sp64 >= 0;
            ctx.beginPath();
            if (fill && Math.abs(sp64) < 360 * 64) {
              ctx.moveTo(cx, cy);
            }
            ctx.ellipse(cx, cy, rx, ry, 0, startRad, endRad, ccw);
            if (fill) {
              ctx.closePath();
              ctx.fillStyle = this.colorCSS;
              ctx.fill();
            } else {
              ctx.strokeStyle = this.colorCSS;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
          }
          break;
        }

        case OP_BEZIER: {
          if (pos + 40 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const x1  = dv.getInt32(pos, true);  pos += 4;
          const y1  = dv.getInt32(pos, true);  pos += 4;
          const c1x = dv.getInt32(pos, true);  pos += 4;
          const c1y = dv.getInt32(pos, true);  pos += 4;
          const c2x = dv.getInt32(pos, true);  pos += 4;
          const c2y = dv.getInt32(pos, true);  pos += 4;
          const x2  = dv.getInt32(pos, true);  pos += 4;
          const y2  = dv.getInt32(pos, true);  pos += 4;
          const lw  = dv.getInt32(pos, true);  pos += 4;
          const ctx = this._getCtx(sid);
          if (ctx) {
            ctx.strokeStyle = this.colorCSS;
            ctx.lineWidth = lw;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x2, y2);
            ctx.stroke();
          }
          break;
        }

        case OP_TEXT: {
          if (pos + 17 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid   = dv.getUint32(pos, true); pos += 4;
          const x     = dv.getInt32(pos, true);  pos += 4;
          const y     = dv.getInt32(pos, true);  pos += 4;
          const fsize = dv.getUint16(pos, true); pos += 2;
          const style = dv.getUint8(pos++);
          const tlen  = dv.getUint16(pos, true); pos += 2;
          if (pos + tlen > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const text  = textDecoder.decode(u8.subarray(pos, pos + tlen));
          pos += tlen;
          const ctx = this._getCtx(sid);
          if (ctx) {
            ctx.fillStyle = this.colorCSS;
            ctx.font = makeFontCSS(fsize, style);
            ctx.textBaseline = 'alphabetic';
            ctx.fillText(text, x, y);
          }
          break;
        }

        case OP_COPY_AREA: {
          if (pos + 32 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const srcId = dv.getUint32(pos, true); pos += 4;
          const sx    = dv.getInt32(pos, true);  pos += 4;
          const sy    = dv.getInt32(pos, true);  pos += 4;
          const sw    = dv.getInt32(pos, true);  pos += 4;
          const sh    = dv.getInt32(pos, true);  pos += 4;
          const dstId = dv.getUint32(pos, true); pos += 4;
          const dx    = dv.getInt32(pos, true);  pos += 4;
          const dy    = dv.getInt32(pos, true);  pos += 4;
          const src   = this.surfaces.get(srcId);
          const dst   = this.surfaces.get(dstId);
          if (src && dst && dst.ctx && sw > 0 && sh > 0) {
            const sScale = src.scale || 1;
            const dScale = dst.scale || 1;
            const prevSmooth = dst.ctx.imageSmoothingEnabled;
            // Exact 1:1 Retina surface blit or crisp 1x pixel-art bitmap copy
            if (sScale === dScale || src.isBitmap) {
              dst.ctx.imageSmoothingEnabled = false;
            }
            dst.ctx.drawImage(
              src.canvas,
              sx * sScale,
              sy * sScale,
              sw * sScale,
              sh * sScale,
              dx,
              dy,
              sw,
              sh
            );
            dst.ctx.imageSmoothingEnabled = prevSmooth;
          }
          break;
        }

        case OP_PUT_RGBA: {
          if (pos + 12 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const w   = dv.getInt32(pos, true);  pos += 4;
          const h   = dv.getInt32(pos, true);  pos += 4;
          const n   = w * h * 4;
          if (w <= 0 || h <= 0 || pos + n > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const s = this.surfaces.get(sid);
          if (s && s.ctx) {
            if (sid === 0 && (s.scale || 1) !== 1) {
              const tmp = this.createOffscreen(w, h);
              const tctx = tmp.getContext('2d');
              if (tctx) {
                const imgData = tctx.createImageData(w, h);
                imgData.data.set(u8.subarray(pos, pos + n));
                tctx.putImageData(imgData, 0, 0);
                const prevSmooth = s.ctx.imageSmoothingEnabled;
                s.ctx.imageSmoothingEnabled = false;
                s.ctx.drawImage(tmp, 0, 0, w, h);
                s.ctx.imageSmoothingEnabled = prevSmooth;
              }
            } else {
              if (sid !== 0 && (s.scale !== 1 || s.canvas.width !== w || s.canvas.height !== h)) {
                s.canvas.width = w;
                s.canvas.height = h;
                s.width = w;
                s.height = h;
                s.scale = 1;
                s.ctx = s.canvas.getContext('2d');
                if (s.ctx) s.ctx.setTransform(1, 0, 0, 1, 0, 0);
              }
              s.isBitmap = true;
              if (s.ctx) {
                const imgData = s.ctx.createImageData(w, h);
                imgData.data.set(u8.subarray(pos, pos + n));
                s.ctx.putImageData(imgData, 0, 0);
              }
            }
          }
          pos += n;
          break;
        }

        case OP_SAVE_CLIP: {
          if (pos + 20 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const x   = dv.getInt32(pos, true);  pos += 4;
          const y   = dv.getInt32(pos, true);  pos += 4;
          const w   = dv.getInt32(pos, true);  pos += 4;
          const h   = dv.getInt32(pos, true);  pos += 4;
          const ctx = this._getCtx(sid);
          if (ctx) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
          }
          break;
        }

        case OP_RESTORE: {
          if (pos + 4 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const ctx = this._getCtx(sid);
          if (ctx) ctx.restore();
          break;
        }

        case OP_SET_ALPHA: {
          if (pos + 5 > len) return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
          const sid = dv.getUint32(pos, true); pos += 4;
          const a   = dv.getUint8(pos++);
          const ctx = this._getCtx(sid);
          if (ctx) ctx.globalAlpha = a / 255;
          break;
        }

        case OP_FLUSH:
          this.framesRendered++;
          sawFlush = true;
          break;

        default:
          // Unknown opcode: stop decoding this batch safely
          return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
      }
    }
    return { sawFlush, framesRendered: this.framesRendered, opsExecuted: this.opsExecuted };
  }
}
