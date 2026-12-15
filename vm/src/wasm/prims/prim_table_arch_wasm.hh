/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

// Architecture-specific primitive table entries for WASM_ARCH.

# ifndef IN_PRIM_TABLE

extern oop web_display_width_prim(oop);
extern oop web_display_height_prim(oop);
extern oop web_surface_create_prim(oop, oop, oop);
extern oop web_surface_destroy_prim(oop, oop);
extern oop web_set_color_prim(oop, oop, oop, oop, oop);
extern oop web_fill_rect_prim(oop, oop, oop, oop, oop, oop);
extern oop web_stroke_rect_prim(oop, oop, oop, oop, oop, oop, oop);
extern oop web_line_prim(oop, oop, oop, oop, oop, oop, oop);
extern oop web_poly_prim(oop, oop, oop, oop, oop, oop, oop);
extern oop web_arc_prim(oop, oop, oop, oop, oop, oop, oop, oop, oop, oop);
extern oop web_bezier_prim(oop, oop, oop, oop);
extern oop web_text_prim(oop, oop, oop, oop, oop, oop, oop);
extern oop web_copy_area_prim(oop, oop, oop, oop, oop, oop, oop, oop, oop);
extern oop web_put_rgba_prim(oop, oop, oop, oop, oop);
extern oop web_save_clip_prim(oop, oop, oop, oop, oop, oop);
extern oop web_restore_prim(oop, oop);
extern oop web_set_alpha_prim(oop, oop, oop);
extern oop web_display_flush_prim(oop);
extern oop web_text_width_prim(oop, oop, oop, oop);
extern oop web_display_events_pending_prim(oop);
extern oop web_display_next_event_prim(oop, oop);
extern oop web_display_peek_event_prim(oop, oop);
extern oop web_clipboard_get_prim(oop);
extern oop web_clipboard_set_prim(oop, oop);

# else

{
  "WebDisplayWidth", fntype(&web_display_width_prim),
  ExternalPrimitive, IntegerPrimType,
  SIDEEFFECTS,
  "Return current browser canvas width in CSS pixels."
},
{
  "WebDisplayHeight", fntype(&web_display_height_prim),
  ExternalPrimitive, IntegerPrimType,
  SIDEEFFECTS,
  "Return current browser canvas height in CSS pixels."
},
{
  "WebSurfaceCreateWidth:Height:", fntype(&web_surface_create_prim),
  ExternalPrimitive, IntegerPrimType,
  SIDEEFFECTS,
  "Allocate an offscreen browser 2D surface and return its surface ID."
},
{
  "WebSurfaceDestroy:", fntype(&web_surface_destroy_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Destroy an offscreen browser 2D surface."
},
{
  "WebSetColorR:G:B:A:", fntype(&web_set_color_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Set current RGBA drawing color (0..255)."
},
{
  "WebFillRectSurface:X:Y:W:H:", fntype(&web_fill_rect_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Fill a rectangle on the specified browser 2D surface."
},
{
  "WebStrokeRectSurface:X:Y:W:H:Width:", fntype(&web_stroke_rect_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Stroke a rectangle on the specified browser 2D surface."
},
{
  "WebLineSurface:X1:Y1:X2:Y2:Width:", fntype(&web_line_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Draw a line segment on the specified browser 2D surface."
},
{
  "WebPolySurface:Xs:Ys:Fill:Closed:Width:", fntype(&web_poly_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Draw or fill a polygon/polyline on the specified browser 2D surface."
},
{
  "WebArcSurface:X:Y:W:H:Start:Span:Fill:Width:", fntype(&web_arc_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Draw or fill an elliptical arc on the specified browser 2D surface."
},
{
  "WebBezierSurface:Coords:Width:", fntype(&web_bezier_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Draw a cubic bezier curve on the specified browser 2D surface."
},
{
  "WebTextSurface:X:Y:Size:Style:Text:", fntype(&web_text_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Draw text at baseline (x, y) on the specified browser 2D surface."
},
{
  "WebCopyAreaSrc:SX:SY:W:H:Dst:DX:DY:", fntype(&web_copy_area_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Blit a rectangular region between browser 2D surfaces."
},
{
  "WebPutRGBASurface:W:H:Bytes:", fntype(&web_put_rgba_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Upload an RGBA8888 bitmap onto the specified browser 2D surface."
},
{
  "WebSaveClipSurface:X:Y:W:H:", fntype(&web_save_clip_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Save surface context state and intersect clipping rectangle."
},
{
  "WebRestoreSurface:", fntype(&web_restore_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Restore surface context state."
},
{
  "WebSetAlphaSurface:Alpha:", fntype(&web_set_alpha_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Set global alpha (0..255) on a browser 2D surface."
},
{
  "WebDisplayFlush", fntype(&web_display_flush_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Emit a frame flush marker to the browser display command stream."
},
{
  "WebTextWidth:Size:Style:", fntype(&web_text_width_prim),
  ExternalPrimitive, IntegerPrimType,
  NOSIDEEFFECTS,
  "Estimate text advance width in CSS pixels."
},
{
  "WebDisplayEventsPending", fntype(&web_display_events_pending_prim),
  ExternalPrimitive, IntegerPrimType,
  SIDEEFFECTS,
  "Return the number of queued browser input events."
},
{
  "WebDisplayNextEvent:", fntype(&web_display_next_event_prim),
  ExternalPrimitive, BooleanPrimType,
  SIDEEFFECTS,
  "Dequeue the next browser input event into a 7-slot vector."
},
{
  "WebDisplayPeekEvent:", fntype(&web_display_peek_event_prim),
  ExternalPrimitive, BooleanPrimType,
  SIDEEFFECTS,
  "Peek at the next browser input event into a 7-slot vector."
},
{
  "WebClipboardGet", fntype(&web_clipboard_get_prim),
  ExternalPrimitive, StringPrimType,
  SIDEEFFECTS,
  "Return the current browser clipboard text."
},
{
  "WebClipboardSet:", fntype(&web_clipboard_set_prim),
  ExternalPrimitive, ReceiverPrimType,
  SIDEEFFECTS,
  "Store text into the browser clipboard."
},

# endif
