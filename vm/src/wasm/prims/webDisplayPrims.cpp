/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include <cmath>
# include <cstdint>
# include <cstring>
# include <string>
# include <vector>
# include "_webDisplayPrims.cpp.incl"

extern void wasm_deliver_signal(int ossig);

// Binary 2D display command stream + input event ring buffer for browser Morphic (UI2).
// Zero Asyncify, zero pthreads, zero SharedArrayBuffer.

namespace {

enum WebDisplayOp : uint8_t {
  OP_SURFACE_CREATE  = 0x01,
  OP_SURFACE_DESTROY = 0x02,
  OP_SET_COLOR       = 0x03,
  OP_FILL_RECT       = 0x04,
  OP_STROKE_RECT     = 0x05,
  OP_LINE            = 0x06,
  OP_POLY            = 0x07,
  OP_ARC             = 0x08,
  OP_BEZIER          = 0x09,
  OP_TEXT            = 0x0A,
  OP_COPY_AREA       = 0x0B,
  OP_PUT_RGBA        = 0x0C,
  OP_SAVE_CLIP       = 0x0D,
  OP_RESTORE         = 0x0E,
  OP_SET_ALPHA       = 0x0F,
  OP_FLUSH           = 0x10
};

static std::vector<uint8_t> g_cmd_buf;
static uint32_t g_next_surface_id = 1;
static int32_t  g_display_w = 1280;
static int32_t  g_display_h = 800;
static double   g_display_dpr = 1.0;

struct WebInputEvent {
  int32_t type;
  int32_t x;
  int32_t y;
  int32_t code;
  int32_t mods;
  int32_t ch;
  int32_t ts;
};

static const size_t WEB_EVT_CAP = 512;
static WebInputEvent g_evt_ring[WEB_EVT_CAP];
static size_t g_evt_head = 0;
static size_t g_evt_tail = 0;

static inline size_t evt_count() {
  return (g_evt_tail + WEB_EVT_CAP - g_evt_head) % WEB_EVT_CAP;
}

static const size_t WEB_CMD_BUF_MAX_BYTES = 16u * 1024u * 1024u;
static const int32_t WEB_MAX_SURFACE_DIM = 8192;

static inline bool cmd_buf_has_room(size_t extra) {
  return g_cmd_buf.size() + extra <= WEB_CMD_BUF_MAX_BYTES;
}

static inline void emit_u8(uint8_t v) {
  if (!cmd_buf_has_room(1)) return;
  g_cmd_buf.push_back(v);
}

static inline void emit_u16(uint16_t v) {
  if (!cmd_buf_has_room(2)) return;
  g_cmd_buf.push_back((uint8_t)(v & 0xFFu));
  g_cmd_buf.push_back((uint8_t)((v >> 8) & 0xFFu));
}

static inline void emit_u32(uint32_t v) {
  if (!cmd_buf_has_room(4)) return;
  g_cmd_buf.push_back((uint8_t)(v & 0xFFu));
  g_cmd_buf.push_back((uint8_t)((v >> 8) & 0xFFu));
  g_cmd_buf.push_back((uint8_t)((v >> 16) & 0xFFu));
  g_cmd_buf.push_back((uint8_t)((v >> 24) & 0xFFu));
}

static inline void emit_i32(int32_t v) {
  emit_u32((uint32_t)v);
}

static inline void emit_bytes(const void* data, size_t n) {
  if (n == 0 || !cmd_buf_has_room(n)) return;
  const uint8_t* p = (const uint8_t*)data;
  g_cmd_buf.insert(g_cmd_buf.end(), p, p + n);
}

static inline bool oop_to_int(oop x, int32_t& out) {
  if (x->is_smi()) {
    out = smiOop(x)->value();
    return true;
  }
  if (x->is_float()) {
    double d = (double)floatOop(x)->value();
    if (!std::isfinite(d)) return false;
    if (d > 2147483647.0) d = 2147483647.0;
    else if (d < -2147483648.0) d = -2147483648.0;
    out = (int32_t)d;
    return true;
  }
  return false;
}

// Helvetica/Sans proportional advance width table (in thousandths of em) for ASCII 32..126
static const uint16_t kHelveticaWidths[95] = {
  278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278, // 32..47  SP ! " # $ % & ' ( ) * + , - . /
  556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556, // 48..63  0-9 : ; < = > ?
  1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,// 64..79  @ A-O
  667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556, // 80..95  P-Z [ \ ] ^ _
  333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556, // 96..111 ` a-o
  556,556,333,500,278,556,500,722,500,500,500,334,260,334,584      // 112..126 p-z { | } ~
};

// Runtime-measured browser glyph widths (in thousandths of em) uploaded at worker boot:
// slot 0 = sans, 1 = sans bold, 2 = mono, 3 = serif
static uint16_t g_measured_widths[4][95];
static bool     g_measured_valid[4] = { false, false, false, false };

// Synchronous-to-Self clipboard buffer bridged to browser main thread
static const size_t WEB_CLIPBOARD_MAX_BYTES = 1024u * 1024u;
static std::string g_clipboard_text;
static bool        g_clipboard_dirty = false;

} // namespace

// ---------------------------------------------------------------------------
// Exported C ABI for vm-worker.js
// ---------------------------------------------------------------------------

extern "C" {

uint32_t web_display_flush_ptr() {
  return g_cmd_buf.empty() ? 0u : (uint32_t)(uintptr_t)g_cmd_buf.data();
}

uint32_t web_display_flush_len() {
  return (uint32_t)g_cmd_buf.size();
}

void web_display_flush_consume() {
  g_cmd_buf.clear();
}

void web_display_push_event(int32_t type, int32_t x, int32_t y,
                            int32_t code, int32_t mods, int32_t ch, int32_t ts) {
  // Coalesce consecutive mouseMotion (type == 7) events to prevent queue flooding
  if (type == 7 && evt_count() > 0) {
    size_t prev = (g_evt_tail + WEB_EVT_CAP - 1) % WEB_EVT_CAP;
    if (g_evt_ring[prev].type == 7) {
      g_evt_ring[prev].x = x;
      g_evt_ring[prev].y = y;
      g_evt_ring[prev].mods = mods;
      g_evt_ring[prev].ts = ts;
      wasm_deliver_signal(SIGIO);
      return;
    }
  }
  size_t next = (g_evt_tail + 1) % WEB_EVT_CAP;
  if (next == g_evt_head) {
    // Drop oldest if ring full
    g_evt_head = (g_evt_head + 1) % WEB_EVT_CAP;
  }
  g_evt_ring[g_evt_tail] = { type, x, y, code, mods, ch, ts };
  g_evt_tail = next;
  wasm_deliver_signal(SIGIO);
}

void web_display_set_size(int32_t w, int32_t h, double dpr) {
  if (w > 0) g_display_w = w > WEB_MAX_SURFACE_DIM ? WEB_MAX_SURFACE_DIM : w;
  if (h > 0) g_display_h = h > WEB_MAX_SURFACE_DIM ? WEB_MAX_SURFACE_DIM : h;
  if (std::isfinite(dpr) && dpr > 0.0) g_display_dpr = dpr > 4.0 ? 4.0 : dpr;
  // Push windowResize (type == 11) with new width/height
  web_display_push_event(11, g_display_w, g_display_h, 0, 0, 0, 0);
}

void web_display_set_font_widths(int32_t slot, const uint16_t* widths95) {
  if (slot < 0 || slot >= 4 || !widths95) return;
  memcpy(g_measured_widths[slot], widths95, 95 * sizeof(uint16_t));
  g_measured_valid[slot] = true;
}

void web_clipboard_push(const unsigned char* data, int32_t len) {
  if (!data || len < 0) {
    g_clipboard_text.clear();
    return;
  }
  size_t n = (size_t)len;
  if (n > WEB_CLIPBOARD_MAX_BYTES) n = WEB_CLIPBOARD_MAX_BYTES;
  g_clipboard_text.assign((const char*)data, n);
}

int32_t web_clipboard_dirty() {
  return g_clipboard_dirty ? 1 : 0;
}

uint32_t web_clipboard_ptr() {
  return g_clipboard_text.empty() ? 0u : (uint32_t)(uintptr_t)g_clipboard_text.data();
}

uint32_t web_clipboard_len() {
  return (uint32_t)g_clipboard_text.size();
}

void web_clipboard_consume() {
  g_clipboard_dirty = false;
}

} // extern "C"

// ---------------------------------------------------------------------------
// Self VM primitives (registered in prim_table_arch_wasm.hh)
// ---------------------------------------------------------------------------

oop web_display_width_prim(oop) {
  return as_smiOop(g_display_w);
}

oop web_display_height_prim(oop) {
  return as_smiOop(g_display_h);
}

oop web_surface_create_prim(oop, oop wOop, oop hOop) {
  int32_t w = 0, h = 0;
  if (!oop_to_int(wOop, w) || !oop_to_int(hOop, h))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (w < 1) w = 1; else if (w > WEB_MAX_SURFACE_DIM) w = WEB_MAX_SURFACE_DIM;
  if (h < 1) h = 1; else if (h > WEB_MAX_SURFACE_DIM) h = WEB_MAX_SURFACE_DIM;
  uint32_t id = g_next_surface_id++;
  if (!cmd_buf_has_room(13)) return as_smiOop((smi)id);
  emit_u8(OP_SURFACE_CREATE);
  emit_u32(id);
  emit_i32(w);
  emit_i32(h);
  return as_smiOop((smi)id);
}

oop web_surface_destroy_prim(oop rcvr, oop idOop) {
  int32_t id = 0;
  if (!oop_to_int(idOop, id) || id <= 0)
    return rcvr;
  if (!cmd_buf_has_room(5)) return rcvr;
  emit_u8(OP_SURFACE_DESTROY);
  emit_u32((uint32_t)id);
  return rcvr;
}

oop web_set_color_prim(oop rcvr, oop rOop, oop gOop, oop bOop, oop aOop) {
  int32_t r = 0, g = 0, b = 0, a = 255;
  if (!oop_to_int(rOop, r) || !oop_to_int(gOop, g) ||
      !oop_to_int(bOop, b) || !oop_to_int(aOop, a))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (r < 0) r = 0; else if (r > 255) r = 255;
  if (g < 0) g = 0; else if (g > 255) g = 255;
  if (b < 0) b = 0; else if (b > 255) b = 255;
  if (a < 0) a = 0; else if (a > 255) a = 255;
  if (!cmd_buf_has_room(5)) return rcvr;
  emit_u8(OP_SET_COLOR);
  emit_u8((uint8_t)r);
  emit_u8((uint8_t)g);
  emit_u8((uint8_t)b);
  emit_u8((uint8_t)a);
  return rcvr;
}

oop web_fill_rect_prim(oop rcvr, oop sidOop, oop xOop, oop yOop, oop wOop, oop hOop) {
  int32_t sid, x, y, w, h;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(xOop, x) || !oop_to_int(yOop, y) ||
      !oop_to_int(wOop, w) || !oop_to_int(hOop, h))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (!cmd_buf_has_room(21)) return rcvr;
  emit_u8(OP_FILL_RECT);
  emit_u32((uint32_t)sid);
  emit_i32(x); emit_i32(y); emit_i32(w); emit_i32(h);
  return rcvr;
}

oop web_stroke_rect_prim(oop rcvr, oop sidOop, oop xOop, oop yOop, oop wOop, oop hOop, oop lwOop) {
  int32_t sid, x, y, w, h, lw;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(xOop, x) || !oop_to_int(yOop, y) ||
      !oop_to_int(wOop, w) || !oop_to_int(hOop, h) || !oop_to_int(lwOop, lw))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (!cmd_buf_has_room(25)) return rcvr;
  emit_u8(OP_STROKE_RECT);
  emit_u32((uint32_t)sid);
  emit_i32(x); emit_i32(y); emit_i32(w); emit_i32(h); emit_i32(lw < 1 ? 1 : lw);
  return rcvr;
}

oop web_line_prim(oop rcvr, oop sidOop, oop x1Oop, oop y1Oop, oop x2Oop, oop y2Oop, oop lwOop) {
  int32_t sid, x1, y1, x2, y2, lw;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(x1Oop, x1) || !oop_to_int(y1Oop, y1) ||
      !oop_to_int(x2Oop, x2) || !oop_to_int(y2Oop, y2) || !oop_to_int(lwOop, lw))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (!cmd_buf_has_room(25)) return rcvr;
  emit_u8(OP_LINE);
  emit_u32((uint32_t)sid);
  emit_i32(x1); emit_i32(y1); emit_i32(x2); emit_i32(y2); emit_i32(lw < 1 ? 1 : lw);
  return rcvr;
}

oop web_poly_prim(oop rcvr, oop sidOop, oop xsOop, oop ysOop, oop fillOop, oop closedOop, oop lwOop) {
  int32_t sid, lw;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(lwOop, lw) ||
      !xsOop->is_objVector() || !ysOop->is_objVector())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  objVectorOop xs = objVectorOop(xsOop);
  objVectorOop ys = objVectorOop(ysOop);
  fint n = xs->length();
  if (ys->length() < n) n = ys->length();
  if (n <= 0) return rcvr;
  if (n > 4096) n = 4096;
  uint8_t fill   = (fillOop == Memory->trueObj) ? 1 : 0;
  uint8_t closed = (closedOop == Memory->trueObj) ? 1 : 0;

  if (!cmd_buf_has_room(13u + (size_t)n * 8u)) return rcvr;
  emit_u8(OP_POLY);
  emit_u32((uint32_t)sid);
  emit_u8(fill);
  emit_u8(closed);
  emit_u16((uint16_t)n);
  emit_i32(lw < 1 ? 1 : lw);
  for (fint i = 0; i < n; ++i) {
    int32_t px = 0, py = 0;
    oop_to_int(xs->obj_at(i), px);
    oop_to_int(ys->obj_at(i), py);
    emit_i32(px);
    emit_i32(py);
  }
  return rcvr;
}

oop web_arc_prim(oop rcvr, oop sidOop, oop xOop, oop yOop, oop wOop, oop hOop,
                 oop startOop, oop spanOop, oop fillOop, oop lwOop) {
  int32_t sid, x, y, w, h, st, sp, lw;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(xOop, x) || !oop_to_int(yOop, y) ||
      !oop_to_int(wOop, w) || !oop_to_int(hOop, h) || !oop_to_int(startOop, st) ||
      !oop_to_int(spanOop, sp) || !oop_to_int(lwOop, lw))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  uint8_t fill = (fillOop == Memory->trueObj) ? 1 : 0;
  if (!cmd_buf_has_room(34)) return rcvr;
  emit_u8(OP_ARC);
  emit_u32((uint32_t)sid);
  emit_u8(fill);
  emit_i32(x); emit_i32(y); emit_i32(w); emit_i32(h);
  emit_i32(st); emit_i32(sp); emit_i32(lw < 1 ? 1 : lw);
  return rcvr;
}

oop web_bezier_prim(oop rcvr, oop sidOop, oop coordsOop, oop lwOop) {
  int32_t sid, lw;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(lwOop, lw) || !coordsOop->is_objVector())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  objVectorOop cv = objVectorOop(coordsOop);
  if (cv->length() < 8)
    return ErrorCodes::vmString_prim_error(BADSIZEERROR);
  if (!cmd_buf_has_room(41)) return rcvr;
  emit_u8(OP_BEZIER);
  emit_u32((uint32_t)sid);
  for (fint i = 0; i < 8; ++i) {
    int32_t v = 0;
    oop_to_int(cv->obj_at(i), v);
    emit_i32(v);
  }
  emit_i32(lw < 1 ? 1 : lw);
  return rcvr;
}

oop web_text_prim(oop rcvr, oop sidOop, oop xOop, oop yOop, oop sizeOop, oop styleOop, oop textOop) {
  int32_t sid, x, y, fsize, style;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(xOop, x) || !oop_to_int(yOop, y) ||
      !oop_to_int(sizeOop, fsize) || !oop_to_int(styleOop, style) ||
      !textOop->is_byteVector())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  byteVectorOop bv = byteVectorOop(textOop);
  fint len = bv->length();
  if (len <= 0) return rcvr;
  if (len > 4096) len = 4096;
  if (fsize < 4) fsize = 4;
  if (fsize > 512) fsize = 512;
  if (!cmd_buf_has_room(18u + (size_t)len)) return rcvr;
  emit_u8(OP_TEXT);
  emit_u32((uint32_t)sid);
  emit_i32(x); emit_i32(y);
  emit_u16((uint16_t)fsize);
  emit_u8((uint8_t)(style & 0xFF));
  emit_u16((uint16_t)len);
  emit_bytes(bv->bytes(), (size_t)len);
  return rcvr;
}

oop web_copy_area_prim(oop rcvr, oop srcOop, oop sxOop, oop syOop, oop wOop, oop hOop,
                       oop dstOop, oop dxOop, oop dyOop) {
  int32_t src, sx, sy, w, h, dst, dx, dy;
  if (!oop_to_int(srcOop, src) || !oop_to_int(sxOop, sx) || !oop_to_int(syOop, sy) ||
      !oop_to_int(wOop, w) || !oop_to_int(hOop, h) || !oop_to_int(dstOop, dst) ||
      !oop_to_int(dxOop, dx) || !oop_to_int(dyOop, dy))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (!cmd_buf_has_room(33)) return rcvr;
  emit_u8(OP_COPY_AREA);
  emit_u32((uint32_t)src);
  emit_i32(sx); emit_i32(sy); emit_i32(w); emit_i32(h);
  emit_u32((uint32_t)dst);
  emit_i32(dx); emit_i32(dy);
  return rcvr;
}

oop web_put_rgba_prim(oop rcvr, oop sidOop, oop wOop, oop hOop, oop bytesOop) {
  int32_t sid, w, h;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(wOop, w) || !oop_to_int(hOop, h) ||
      !bytesOop->is_byteVector())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (w <= 0 || h <= 0) return rcvr;
  if (w > WEB_MAX_SURFACE_DIM || h > WEB_MAX_SURFACE_DIM)
    return ErrorCodes::vmString_prim_error(BADSIZEERROR);
  byteVectorOop bv = byteVectorOop(bytesOop);
  uint64_t need64 = (uint64_t)w * (uint64_t)h * 4ull;
  if (need64 > (uint64_t)WEB_CMD_BUF_MAX_BYTES || (uint64_t)bv->length() < need64)
    return ErrorCodes::vmString_prim_error(BADSIZEERROR);
  size_t need = (size_t)need64;
  if (!cmd_buf_has_room(13u + need)) return rcvr;
  emit_u8(OP_PUT_RGBA);
  emit_u32((uint32_t)sid);
  emit_i32(w); emit_i32(h);
  emit_bytes(bv->bytes(), need);
  return rcvr;
}

oop web_save_clip_prim(oop rcvr, oop sidOop, oop xOop, oop yOop, oop wOop, oop hOop) {
  int32_t sid, x, y, w, h;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(xOop, x) || !oop_to_int(yOop, y) ||
      !oop_to_int(wOop, w) || !oop_to_int(hOop, h))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (!cmd_buf_has_room(21)) return rcvr;
  emit_u8(OP_SAVE_CLIP);
  emit_u32((uint32_t)sid);
  emit_i32(x); emit_i32(y); emit_i32(w); emit_i32(h);
  return rcvr;
}

oop web_restore_prim(oop rcvr, oop sidOop) {
  int32_t sid;
  if (!oop_to_int(sidOop, sid))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (!cmd_buf_has_room(5)) return rcvr;
  emit_u8(OP_RESTORE);
  emit_u32((uint32_t)sid);
  return rcvr;
}

oop web_set_alpha_prim(oop rcvr, oop sidOop, oop alphaOop) {
  int32_t sid, a;
  if (!oop_to_int(sidOop, sid) || !oop_to_int(alphaOop, a))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  if (a < 0) a = 0; else if (a > 255) a = 255;
  if (!cmd_buf_has_room(6)) return rcvr;
  emit_u8(OP_SET_ALPHA);
  emit_u32((uint32_t)sid);
  emit_u8((uint8_t)a);
  return rcvr;
}

oop web_display_flush_prim(oop rcvr) {
  if (!cmd_buf_has_room(1)) return rcvr;
  emit_u8(OP_FLUSH);
  return rcvr;
}

oop web_text_width_prim(oop, oop textOop, oop sizeOop, oop styleOop) {
  int32_t fsize = 12, style = 0;
  if (!textOop->is_byteVector() || !oop_to_int(sizeOop, fsize) || !oop_to_int(styleOop, style))
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  byteVectorOop bv = byteVectorOop(textOop);
  fint len = bv->length();
  const unsigned char* s = (const unsigned char*)bv->bytes();
  bool isMono  = (style & 4) != 0;
  bool isSerif = (style & 8) != 0;
  bool isBold  = (style & 1) != 0;

  int slot = isMono ? 2 : (isSerif ? 3 : (isBold ? 1 : 0));
  int64_t milli = 0;
  if (g_measured_valid[slot]) {
    const uint16_t* tbl = g_measured_widths[slot];
    for (fint i = 0; i < len; ++i) {
      unsigned char c = s[i];
      milli += (c >= 32 && c <= 126) ? tbl[c - 32] : tbl['m' - 32];
    }
    if (isBold && (isMono || isSerif)) {
      milli = (milli * 106) / 100;
    }
  } else if (isMono) {
    milli = (int64_t)len * 620;
  } else {
    for (fint i = 0; i < len; ++i) {
      unsigned char c = s[i];
      if (c >= 32 && c <= 126) {
        milli += kHelveticaWidths[c - 32];
      } else {
        milli += 600;
      }
    }
    milli = (milli * (isBold ? 120 : 112)) / 100;
  }
  int32_t px = (int32_t)((milli * (int64_t)fsize + 999) / 1000);
  return as_smiOop(px);
}

oop web_clipboard_get_prim(oop) {
  fint len = (fint)g_clipboard_text.size();
  return new_string(g_clipboard_text.data(), len);
}

oop web_clipboard_set_prim(oop rcvr, oop strOop) {
  if (!strOop->is_byteVector())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  byteVectorOop bv = byteVectorOop(strOop);
  size_t n = (size_t)bv->length();
  if (n > WEB_CLIPBOARD_MAX_BYTES) n = WEB_CLIPBOARD_MAX_BYTES;
  g_clipboard_text.assign(bv->bytes(), n);
  g_clipboard_dirty = true;
  return rcvr;
}

oop web_display_events_pending_prim(oop) {
  return as_smiOop((smi)evt_count());
}

static oop fill_event_vec(const WebInputEvent& ev, oop vecOop) {
  if (!vecOop->is_objVector())
    return ErrorCodes::vmString_prim_error(BADTYPEERROR);
  objVectorOop v = objVectorOop(vecOop);
  if (v->length() < 7)
    return ErrorCodes::vmString_prim_error(BADSIZEERROR);
  v->obj_at_put(0, as_smiOop(ev.type), false);
  v->obj_at_put(1, as_smiOop(ev.x),    false);
  v->obj_at_put(2, as_smiOop(ev.y),    false);
  v->obj_at_put(3, as_smiOop(ev.code), false);
  v->obj_at_put(4, as_smiOop(ev.mods), false);
  v->obj_at_put(5, as_smiOop(ev.ch),   false);
  v->obj_at_put(6, as_smiOop(ev.ts),   false);
  return Memory->trueObj;
}

oop web_display_next_event_prim(oop, oop vecOop) {
  if (evt_count() == 0) return Memory->falseObj;
  WebInputEvent ev = g_evt_ring[g_evt_head];
  oop r = fill_event_vec(ev, vecOop);
  if (!r->is_mark()) {
    g_evt_head = (g_evt_head + 1) % WEB_EVT_CAP;
  }
  return r;
}

oop web_display_peek_event_prim(oop, oop vecOop) {
  if (evt_count() == 0) return Memory->falseObj;
  return fill_event_vec(g_evt_ring[g_evt_head], vecOop);
}
