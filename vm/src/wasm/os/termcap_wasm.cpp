/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

// Minimal termcap stubs for Emscripten (avoids linking ncurses while keeping
// termcap_glue.cpp and its Self primitives cleanly linkable).

extern "C" {

int tgetnum(char*) { return -1; }
int tgetflag(char*) { return 0; }
int tgetent(char*, char*) { return 0; }
char* tgetstr(char[2], char**) { return 0; }
char* tgoto(char*, int, int) { return 0; }

} // extern "C"
