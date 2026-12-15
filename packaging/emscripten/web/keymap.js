// keymap.js - Map browser KeyboardEvent / MouseEvent to Self webCanvas.self ui2Event codes.
//
// Modifier bitmask (matches packaging/emscripten/self/webCanvas.self):
//   bit 0 (1)   = Shift
//   bit 1 (2)   = Control
//   bit 2 (4)   = Alt / Option
//   bit 3 (8)   = Meta / Command
//   bit 4 (16)  = Left mouse button
//   bit 5 (32)  = Middle mouse button
//   bit 6 (64)  = Right mouse button
//   bit 7 (128) = CapsLock

export const EVT_LEFT_DOWN   = 1;
export const EVT_LEFT_UP     = 2;
export const EVT_MIDDLE_DOWN = 3;
export const EVT_MIDDLE_UP   = 4;
export const EVT_RIGHT_DOWN  = 5;
export const EVT_RIGHT_UP    = 6;
export const EVT_MOTION      = 7;
export const EVT_KEY_DOWN    = 8;
export const EVT_KEY_UP      = 9;
export const EVT_EXPOSE      = 10;
export const EVT_RESIZE      = 11;
export const EVT_WHEEL_Y     = 12;
export const EVT_WHEEL_X     = 13;

export function encodeModifiers(ev) {
  let m = 0;
  if (ev.shiftKey) m |= 1;
  if (ev.ctrlKey)  m |= 2;
  if (ev.altKey)   m |= 4;
  if (ev.metaKey)  m |= 8;
  if (typeof ev.buttons === 'number') {
    if (ev.buttons & 1) m |= 16; // left
    if (ev.buttons & 4) m |= 32; // middle
    if (ev.buttons & 2) m |= 64; // right
  }
  if (typeof ev.getModifierState === 'function' && ev.getModifierState('CapsLock')) {
    m |= 128;
  }
  return m;
}

// Map DOM mouse button (0=left, 1=middle, 2=right) to Self button index (0, 1, 2),
// with optional 1-button trackpad emulation: Alt+Left -> Middle, Ctrl+Left -> Right.
export function resolveSelfButton(ev) {
  if (ev.button === 1) return 1;
  if (ev.button === 2) return 2;
  if (ev.button === 0) {
    if (ev.altKey && !ev.ctrlKey) return 1;
    if (ev.ctrlKey && !ev.altKey) return 2;
    return 0;
  }
  return 0;
}

export function mapKeyEvent(ev) {
  const key = ev.key || '';
  let ch = 0;
  let code = ev.keyCode || 0;

  switch (key) {
    case 'ArrowLeft':  ch = 28; code = 28; break;
    case 'ArrowRight': ch = 29; code = 29; break;
    case 'ArrowUp':    ch = 30; code = 30; break;
    case 'ArrowDown':  ch = 31; code = 31; break;
    case 'Backspace':  ch = 8;  code = 8;  break;
    case 'Tab':        ch = 9;  code = 9;  break;
    case 'Enter':      ch = 13; code = 13; break;
    case 'Escape':     ch = 27; code = 27; break;
    case 'Delete':     ch = 127; code = 127; break;
    case 'Home':       ch = 1;  code = 1;  break;
    case 'End':        ch = 5;  code = 5;  break;
    default:
      if (key.length === 1) {
        const cp = key.charCodeAt(0);
        if (cp >= 32 && cp <= 126) {
          ch = cp;
          code = cp;
        } else if (cp < 256) {
          ch = cp;
          code = cp;
        }
      }
      break;
  }

  return {
    code,
    ch,
    mods: encodeModifiers(ev),
  };
}
